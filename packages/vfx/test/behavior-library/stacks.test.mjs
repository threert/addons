import assert from 'node:assert/strict'
import test from 'node:test'
import { behaviorLibrarySchema } from '@threert/authoring'
import { planBehaviorLibrary, evaluateBehavior } from '../../src/behaviors/index.ts'
import { createBehaviorLibrary } from '../../src/webgpu/behaviors/index.ts'
import { stacks, amplified } from './examples.mjs'

const row = { position: [0, 0, 0], velocity: [0, 0, 0] }
const plane = (normal, height) => ({
  kind: 'surface',
  point: [0, 0, 0],
  normal,
  height,
  stiffness: 1,
  damping: 0,
})
const stack = (...use) => ({ kind: 'stack', combine: 'sum', use })
function source() {
  return {
    format: 'threert.behaviors/1',
    id: 'Maneuver',
    modules: {
      capped: { ...stack('wind', 'lift'), maxAcceleration: 5 },
      drift: { kind: 'stack', combine: 'average', use: ['wind', { module: 'lift', weight: 3 }] },
      wind: plane([1, 0, 0], 6),
      lift: plane([0, 1, 0], 8),
    },
    programs: {
      run: {
        capacity: 4,
        maxSpeed: 100,
        maxAcceleration: 50,
        use: [{ module: 'capped', weight: 2 }, 'drift'],
      },
    },
  }
}

test('stack weights, local acceleration caps and the final speed cap apply in order', () => {
  const doc = source()
  const plan = planBehaviorLibrary(behaviorLibrarySchema.parse(doc))
  const graph = plan.programs.run.graph
  assert.deepEqual(
    graph.steps.map(s => s.id),
    ['wind', 'lift', 'capped', 'drift'],
  )
  assert.deepEqual(graph.steps[3].inputs, [
    { slot: 0, weight: 0.25 },
    { slot: 1, weight: 0.75 },
  ])
  assert(Object.isFrozen(graph.steps[3].inputs[0]))
  doc.modules.wind.height = 100
  const [result] = evaluateBehavior(plan, 'run', [row], 0.5)
  // Capped (6,8) becomes (3,4), then doubled. Drift is 25% wind and 75% lift.
  assert.deepEqual(result.acceleration, [7.5, 14, 0])
  assert.deepEqual(result.velocity, [3.75, 7, 0])
  const adjusted = source()
  adjusted.programs.run.maxSpeed = 2
  adjusted.programs.run.maxAcceleration = 8
  const [clamped] = evaluateBehavior(planBehaviorLibrary(adjusted), 'run', [row], 0.5)
  assert(Math.abs(Math.hypot(...clamped.acceleration) - 8) < 1e-6)
  assert(Math.abs(Math.hypot(...clamped.velocity) - 2) < 1e-6)
})

test('shared stack nodes and neighborhood queries execute once per particle across branches', () => {
  const library = createBehaviorLibrary(behaviorLibrarySchema.parse(stacks()))
  const { run, glide } = library.plan.programs
  assert.deepEqual(
    run.graph.steps.map(s => s.id),
    ['shoal', 'roost', 'cruise', 'updraft', 'avoidStem', 'climb', 'glide', 'skim'],
  )
  assert.equal(run.cost.comparisons, 128 * 127)
  assert.equal(run.cost.dispatches, 5)
  assert.deepEqual(glide.anchors, ['beacon', 'ground'])
  const rows = [row, { position: [0.28, 0, 0], velocity: [-1, 0, 0] }]
  const before = evaluateBehavior(library.plan, 'glide', rows, 0.25)
  const after = evaluateBehavior(library.plan, 'glide', rows, 0.25, { beacon: [1, 0, 0] })
  assert(before.every(item => item.neighbors === 1 && item.examined === 1))
  assert.notDeepEqual(before[0].velocity, after[0].velocity)
  assert.deepEqual(before, evaluateBehavior(library.plan, 'glide', rows, 0.25))
  const code = library.kernels[library.stages.run.sequence.at(-1).kernel].body
  assert.equal(code.match(/let distanceLeft=/g).length, 1)
  assert.doesNotMatch(code, /cruise|avoidStem/)
})

function reject(doc, path) {
  assert.throws(() => planBehaviorLibrary(doc), { pointer: path })
  const parsed = behaviorLibrarySchema.safeParse(doc)
  assert.equal(parsed.success, false)
  assert(
    parsed.error.issues.some(issue => '/' + issue.path.join('/') === path),
    JSON.stringify(parsed.error.issues),
  )
}
test('graph diagnostics identify cycles, dangling references and invalid averages even in unused stacks', () => {
  const cycle = source()
  cycle.modules.drift.use = ['capped']
  cycle.modules.capped.use = ['drift']
  reject(cycle, '/modules/drift/use/0')
  const missing = source()
  missing.modules.unused = stack('typo')
  reject(missing, '/modules/unused/use/0')
  const unused = source()
  unused.modules.cycle = stack('cycle')
  reject(unused, '/modules/cycle/use/0')
  const zero = source()
  zero.modules.drift.use = [{ module: 'wind', weight: 0 }]
  reject(zero, '/modules/drift/use')
  const many = stacks()
  many.modules.second = { ...many.modules.shoal }
  many.modules.skim.use = ['second']
  reject(many, '/modules/skim/use/0')
  const queries = stacks()
  queries.programs.run.capacity = 32768
  reject(queries, '/programs/run/capacity')
})

test('depth, weighted links and distinct node limits constrain the compiled graph without tree expansion', () => {
  const huge = amplified()
  const plan = planBehaviorLibrary(huge)
  assert.equal(plan.programs.run.graph.steps.length, 7)
  assert(Math.abs(evaluateBehavior(plan, 'run', [row], 0.5)[0].velocity[0] - 3) < 1e-6)
  huge.modules.extra = stack('boost5')
  huge.programs.run.use = ['extra']
  reject(huge, '/programs/run/use/0')
  const dense = source()
  dense.programs.run.use = []
  for (let i = 0; i < 8; i++) {
    dense.modules['stack' + i] = stack(...Array(16).fill('wind'))
    dense.programs.run.use.push('stack' + i)
  }
  reject(dense, '/modules/stack7/use/8')
  const wide = source()
  wide.programs.run.use = ['a', 'b']
  for (let i = 0; i < 32; i++) wide.modules['leaf' + i] = plane([1, 0, 0], i)
  wide.modules.a = stack(...Array.from({ length: 16 }, (_, i) => 'leaf' + i))
  wide.modules.b = stack(...Array.from({ length: 16 }, (_, i) => 'leaf' + (16 + i)))
  reject(wide, '/modules/b/use/15')
})
