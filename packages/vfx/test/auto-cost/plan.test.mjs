import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, compileLibrary } from '../../src/compiler.ts'
import { planBurstService } from '../../src/burst-service/plan.ts'
import { explainEffect } from '../../src/diagnostics/explain.ts'
import { planExecution, planLibraryExecution } from '../../src/execution/index.ts'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'
import { planStateless } from '../../src/stateless/plan.ts'
import {
  compareMaterialVariants,
  inspectMaterialVariants,
  inspectVariantProjects,
  planMaterialVariants,
  statelessVariantPlans,
} from '../../src/variants.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'
import { sword } from '../weapon-ribbon/effect.ts'
import { impact, profile } from '../burst-service/fixture.ts'

const material = spec('frost', ['gain'])
const assets = { materials: new Map([['frost', material]]), meshes: new Set(['tile']) }
const options = {
  capabilities: { compute: true },
  pool: { mode: 'auto' },
  maxPlays: 3,
  views: 2,
  vertices: { 'spark/piece': 13 },
}
const compile = doc => compileEffect(doc, assets)

// The same repeated, two-width trigger timeline as the random-access fixture.
// The additional layer needs a persistent drag solver. All share one material.
function source(mixed = true) {
  const spark = particle()
  spark.lifetime = [0.15, 0.25]
  spark.output.bindings = { gain: { param: 'pulse' } }
  spark.outputs = {
    halo: {
      shape: { kind: 'stretched', length: 2, speed: 0.25 },
      material: 'frost',
      bindings: {
        gain: {
          curve: [
            [0, 0],
            [1, 1],
          ],
        },
      },
    },
    piece: { shape: { kind: 'mesh', mesh: 'tile' }, material: 'frost' },
  }
  const doc = {
    id: 'Field',
    duration: 2,
    params: { pulse: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.5, read: 'live' } },
    layers: { spark: { type: 'emitter', settings: spark } },
    timeline: {
      wave: { kind: 'burst', layer: 'spark', count: 8, start: 0.012345, every: 0.1, duration: 0.61 },
      pop: { kind: 'burst', layer: 'spark', count: 8, start: 0.25 },
      ping: { kind: 'burst', layer: 'spark', count: 4, start: 0.5 },
    },
  }
  if (mixed) {
    const heavy = particle()
    heavy.motion.limit = { speed: 5, drag: 1, dampen: 0.1, bySize: false, bySpeed: false }
    doc.layers.heavy = { type: 'emitter', settings: heavy }
    doc.timeline.fire = { kind: 'burst', layer: 'heavy', count: 3 }
  }
  return doc
}

test('mixed execution charges trigger tables once and evaluates the indexed vertices of each view', () => {
  const p = compile(source())
  assert.deepEqual(planStateless(p).partition, { stateless: ['spark'], runtime: ['heavy'] })
  const { spark, heavy } = planExecution(p, options)
  assert.equal(spark.pool.path, 'stateless')
  assert.equal(spark.path, 'vertex')
  assert.deepEqual(spark.available, ['vertex'])
  assert.deepEqual(spark.stages, {
    motion: 'vertex',
    data: 'none',
    bindings: 'vertex',
    attributes: 'vertex',
    geometry: 'vertex',
  })
  assert.deepEqual(
    spark.pool.stateless.map(g => [g.count, g.bursts, g.stride]),
    [
      [8, 4, 8],
      [4, 1, 8],
    ],
  )
  const capacity = 36 * 3,
    bytes = 5 * 8 * 16 * 3
  assert.equal(spark.cost.capacity, capacity)
  assert.equal(spark.cost.uploadBytes, bytes)
  assert.equal(spark.cost.storageBytes, bytes)
  assert.equal(spark.cost.bindingComponents, 1)
  assert.equal(spark.cost.bindingBytes, 0)
  assert.equal(spark.cost.keyLoadsPerEvaluation, 15)
  assert.equal(spark.cost.sharedInstanceBytes, 0)
  assert.equal(spark.cost.workgroups, 0)
  assert.equal(spark.outputs.halo.cost.bindingCurveBytes, 2 * 3 * 17 * 16)
  assert.equal(spark.outputs.halo.cost.bindingKeyLoadsPerVertex, 3)
  for (const [name, output] of Object.entries(spark.outputs)) {
    assert.equal(output.stages.motion, 'vertex')
    assert.equal(output.cost.evaluations, capacity * 2 * (name === 'piece' ? 13 : 4))
    assert.equal(output.cost.vertexEvaluations, output.cost.evaluations)
    assert.deepEqual([output.cost.workgroups, output.cost.storageBytes, output.cost.uploadBytes], [0, 0, 0])
    assert.equal(output.hostAccesses.length, 0)
  }
  assert.deepEqual(Object.keys(spark.motionByTrack).sort(), ['ping', 'pop', 'wave'])
  for (const motion of Object.values(spark.motionByTrack)) {
    assert.deepEqual(
      [motion.path, motion.kind, motion.stateBytes, motion.birthBytes],
      ['vertex', 'analytic', 0, 128],
    )
    assert(Object.isFrozen(motion))
  }
  assert.equal(heavy.pool.path, 'pool')
  assert.equal(heavy.stages.motion, 'compute')
  assert(heavy.cost.workgroups > 0 && heavy.motionByTrack.fire.stateBytes > 0)
  assert.equal(heavy.pool.statelessIssue.pointer, '/layers/heavy/settings/motion/limit')
  assert(Object.isFrozen(spark.cost) && Object.isFrozen(spark.outputs))
})

test('stateless variants are stable across report projections and charge one use per visible draw width', () => {
  const p = compile(source())
  const lib = planLibraryExecution([p], options)
  const report = planMaterialVariants([p], undefined, lib.pools)
  assert.deepEqual(report, planMaterialVariants([p], undefined, lib.roots))
  const paths = new Map([[p, { spark: { path: 'stateless' }, heavy: { pool: { path: 'pool' } } }]])
  assert.deepEqual(report, planMaterialVariants([p], undefined, paths))
  assert.throws(
    () => planMaterialVariants([p], undefined, new Map([[p, { heavy: { path: 'stateless' } }]])),
    { pointer: '/layers/heavy/settings/motion/limit' },
  )
  assert.deepEqual(
    report,
    planMaterialVariants([p], undefined, new Map([[p, JSON.parse(JSON.stringify(lib.roots.get(p)))]])),
  )
  assert.deepEqual(report, explainEffect(p, options).variants)
  assert.deepEqual([report.uses, report.shaders, report.pipelines, report.materials], [7, 7, 7, 1])
  assert.equal(report.costs.instances, 36 * 3 + 3)
  assert.equal(report.dependencies[0].uses, 7)
  const draws = report.groups.filter(g => g.output === 'stateless')
  assert.equal(draws.length, 6)
  assert.equal(report.groups.filter(g => g.output === 'pool').length, 1)
  for (const geometry of ['sprite', 'stretched', 'mesh']) {
    const same = draws.filter(g => g.geometry === geometry)
    assert.deepEqual(same.map(g => g.sites[0].burstCount).sort(), [4, 8])
    assert.deepEqual(
      same.map(g => g.sites[0].instances).sort((a, b) => a - b),
      [4, 32],
    )
  }
  const projects = inspectVariantProjects([{ id: 'field', variants: report }])
  assert.equal(projects.uses, 7)
  assert.equal(projects.references.find(r => r.kind === 'mesh').uses, 2)
  assert.throws(() => planMaterialVariants([p], { shaders: 6 }, lib.pools), {
    pointer: '/variantBudget/shaders',
  })
  const ordinary = planMaterialVariants([p])
  const pooled = planMaterialVariants(
    [p],
    undefined,
    planLibraryExecution([p], { ...options, pool: { mode: 'required' } }).pools,
  )
  assert.deepEqual([ordinary.shaders, pooled.shaders], [4, 4])
  assert.equal(compareMaterialVariants(pooled, report).addedShaders, 6)
  assert.equal(compareMaterialVariants(ordinary, report).addedShaders, 7)
})

test('seekable and automatic draws count the same uses but only the runtime remaps quality ranks', () => {
  const p = compile(source(false))
  const report = planMaterialVariants([p], undefined, planLibraryExecution([p], options).pools)
  const explicit = planStateless(p, { maxPlays: 23 })
  assert(explicit.ok)
  const seek = planMaterialVariants([p], undefined, statelessVariantPlans(p, explicit))
  assert.deepEqual(seek.costs, report.costs)
  assert.deepEqual(seek, planMaterialVariants([p], undefined, statelessVariantPlans(p, planStateless(p))))
  assert.equal(compareMaterialVariants(seek, report).addedShaders, 6)
  const slower = planLibraryExecution([p], { ...options, pool: { mode: 'auto', hz: 30 } })
  assert.equal(
    compareMaterialVariants(report, planMaterialVariants([p], undefined, slower.pools)).addedShaders,
    6,
  )
  const a = source(false),
    b = source(false)
  b.params.pulse.default = 0.9
  b.timeline.pop.start = 0.123456
  b.layers.spark.settings.motion.position = [3, 0, 1]
  b.layers.spark.settings.output.opacity[0][1] = 0.25
  b.layers.spark.settings.startSize = { x: [0.25, 0.25], y: 0.25, z: 0.25 }
  Object.assign(b.layers.spark.settings.output, { scale: 1, tint: [1, 1, 1], gain: 1 })
  const project = doc => {
    const program = compile(doc)
    return planMaterialVariants([program], undefined, planLibraryExecution([program], options).pools)
  }
  assert.deepEqual(project(a), project(b))
  b.layers.spark.settings.motion.speed = [0.1, 0.9]
  assert.equal(compareMaterialVariants(project(a), project(b)).addedShaders, 6)
  b.layers.spark.settings.motion.speed = [0, 0]
  b.layers.spark.settings.outputs.halo.shape.length = 1.5
  assert.equal(compareMaterialVariants(project(a), project(b)).addedShaders, 2)
  b.layers.spark.settings.outputs.halo.shape.length = 2
  a.layers.spark.settings.startSize = [0.1, 0.3]
  b.layers.spark.settings.startSize = { x: [0.1, 0.3], y: [0.1, 0.3], z: [0.1, 0.3] }
  assert.equal(compareMaterialVariants(project(a), project(b)).addedShaders, 6)
})

test('hidden stateless draws allocate neither vertex work nor material variants', () => {
  const doc = source(false)
  doc.layers.spark.settings.output.visible = false
  doc.layers.spark.settings.outputs.halo.visible = false
  const p = compile(doc)
  const lib = planLibraryExecution([p], options)
  const { spark } = lib.roots.get(p)
  assert.deepEqual(Object.keys(spark.outputs), ['piece'])
  assert.equal(spark.cost.vertexEvaluations, 36 * 3 * 2 * 13)
  assert.equal(spark.cost.storageBytes, 5 * 7 * 16 * 3)
  const report = planMaterialVariants([p], undefined, lib.pools)
  assert.equal(report.uses, 2)
  assert(report.groups.every(g => g.output === 'stateless' && g.geometry === 'mesh'))
  const use = { spec: material, output: 'stateless' }
  assert.throws(() => inspectMaterialVariants([{ ...use, statelessGeometry: 'trail' }]), {
    pointer: '/uses/0/statelessGeometry',
  })
  assert.throws(() => inspectMaterialVariants([{ ...use, sorted: true }]), { pointer: '/uses/0/sorted' })
  assert.throws(() => inspectMaterialVariants([{ ...use, bindings: { gain: { particle: 'age' } } }]), {
    pointer: '/uses/0/bindings/gain',
  })
  const uses = [
    use,
    { ...use, output: 'pool' },
    { ...use, output: 'sprite' },
    { ...use, statelessGeometry: 'mesh' },
  ]
  assert.equal(inspectMaterialVariants(uses).shaders, 4)
})

test('two occurrences share one compiled child decision and reserve two launch tables per group per play', () => {
  const child = source(false)
  const parent = {
    id: 'Parent',
    parts: { a: { effect: child.id }, b: { effect: child.id, start: 0.25, origin: [1, 2, 0] } },
  }
  const docs = compileLibrary([child, parent], assets)
  const root = docs.get(parent.id),
    p = docs.get(child.id)
  const lib = planLibraryExecution([root, p], options)
  const first = lib.roots.get(root)['a/spark']
  assert.equal(first.pool.path, 'stateless')
  assert.equal(first.pool.slots, 6)
  assert.equal(first.pool, lib.roots.get(root)['b/spark'].pool)
  assert.equal(first.pool, lib.pools.get(p).spark)
  assert.equal(first.cost.capacity, 36 * 6)
  assert.equal(reservedPoolBytes(lib.pools), 5 * 8 * 16 * 6)
  const projection = new Map([[root, lib.roots.get(root)]])
  const report = planMaterialVariants([root], undefined, lib.pools)
  assert.deepEqual(report, planMaterialVariants([root], undefined, projection))
  assert.equal(report.uses, 6)
  assert.equal(report.costs.instances, 36 * 3)
})

test('ribbon history, solver storage and trigger tables use one finite reservation', () => {
  const p = compile(source()),
    blade = compileEffect(sword())
  const library = (mode, maxBytes) =>
    planLibraryExecution([p, blade], {
      ...options,
      pool: { mode, stateless: true, ...(maxBytes !== undefined && { maxBytes }) },
    })
  const plan = library('auto')
  const { spark, heavy } = plan.pools.get(p)
  const required = heavy.storageBytes + spark.storageBytes + plan.ribbons.deviceBytes
  assert.equal(plan.ribbons.path, 'gpu')
  assert.equal(reservedPoolBytes(plan.pools), spark.storageBytes + heavy.storageBytes)
  assert.equal(library('required', required).ribbons.path, 'gpu')
  assert.throws(() => library('required', required - 1), { pointer: '/pool/maxBytes' })
  const fallback = library('auto', required - 1)
  assert.equal(fallback.ribbons.path, 'standard')
  assert.equal(fallback.ribbons.pointer, '/pool/maxBytes')
  assert.equal(fallback.pools.get(p).spark.path, 'stateless')
  assert.equal(fallback.pools.get(p).heavy.path, 'pool')
  for (const pool of [{ mode: 'auto', stateless: false }, { mode: 'required' }]) {
    const projected = planExecution(p, { ...options, pool })
    assert.equal(projected.spark.pool.path, 'pool')
    assert.equal(projected.spark.stages.motion, 'compute')
  }
})

test('missing one trigger byte leaves no phantom reservation or shader in the fallback report', () => {
  const p = compile(source(false))
  const capacity = 5 * 8 * 16 * 3
  const run = (maxBytes, mode = 'auto') =>
    planLibraryExecution([p], { ...options, pool: { mode, stateless: true, maxBytes } })
  const exact = run(capacity)
  assert.equal(exact.pools.get(p).spark.path, 'stateless')
  assert.equal(reservedPoolBytes(exact.pools), capacity)
  const missed = run(capacity - 1)
  assert.equal(missed.pools.get(p).spark.path, 'standard')
  assert.equal(reservedPoolBytes(missed.pools), 0)
  assert.deepEqual(planMaterialVariants([p], undefined, missed.pools), planMaterialVariants([p]))
  assert.throws(() => run(capacity - 1, 'required'), { pointer: '/pool/maxBytes' })
})

test('signal-driven hit cells still require a resident pool even when stateless is enabled', () => {
  const p = compile(impact()),
    programs = new Map([['Hit', p]])
  const { pools } = planLibraryExecution([p], { ...options, maxPlays: 4 })
  const rows = pools.get(p)
  assert.equal(rows.spark.path, 'pool')
  const accepted = planBurstService(profile(), programs, { plans: pools })
  assert.equal(accepted.effects.Hit.maxActivations, 8)
  const plans = new Map([[p, { ...rows, spark: { ...rows.spark, path: 'stateless' } }]])
  assert.throws(() => planBurstService(profile(), programs, { plans }), {
    pointer: '/effects/Hit/layers/spark',
  })
})
test('an implicit automatic policy honors library shader caps without losing a device emitter', () => {
  const p = compile(source()),
    limit = { shaders: 4 }
  const plan = (variantBudget, pool = options.pool) =>
    planLibraryExecution([p], { ...options, pool, variantBudget })
  const direct = plan({ shaders: 7 }),
    shared = plan(limit)
  assert.equal(direct.pools.get(p).spark.path, 'stateless')
  const { spark, heavy } = shared.pools.get(p)
  assert.equal(spark.path, 'pool')
  assert.equal(spark.statelessIssue.pointer, '/variantBudget/shaders')
  assert(Object.isFrozen(spark) && Object.isFrozen(spark.statelessIssue))
  assert.equal(heavy.path, 'pool')
  assert.equal(explainEffect(p, { ...options, variantBudget: limit }).variants.shaders, 4)
  assert.equal(plan({ pipelines: 4 }).pools.get(p).spark.statelessIssue.pointer, '/variantBudget/pipelines')
  assert.throws(() => plan({ shaders: 3 }), { pointer: '/variantBudget/shaders' })
  assert.throws(() => plan(limit, { mode: 'auto', stateless: true }), { pointer: '/variantBudget/shaders' })
  assert.throws(() => plan(limit, { mode: 'required', stateless: true }), {
    pointer: '/variantBudget/shaders',
  })
  assert.throws(() => plan(limit, { mode: 'auto', maxBytes: reservedPoolBytes(direct.pools) }), {
    pointer: '/variantBudget/shaders',
  })
  assert.throws(() => plan({ shaders: -1 }), { pointer: '/variantBudget/shaders' })
})
