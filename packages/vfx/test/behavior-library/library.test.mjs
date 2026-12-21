import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { behaviorLibrarySchema } from '@threert/authoring'
import { planBehaviorLibrary, evaluateBehavior, checkBehaviorCapacity } from '../../src/behaviors/index.ts'
import { createBehaviorLibrary } from '../../src/webgpu/behaviors/index.ts'
import { EffectError } from '../../src/error.ts'

const text = readFileSync(new URL('Flight.behaviors.json', import.meta.url), 'utf8')
const fixture = JSON.parse(text)
const point = (position = [0, 0, 0], velocity = [0, 0, 0]) => ({ position, velocity })
const near = (a, b, e = 1e-8) => assert.ok(Math.abs(a - b) < e, 'expected ' + a + ' near ' + b)
const single = (m, capacity = 32) => ({
  format: 'threert.behaviors/1',
  id: 'Test',
  modules: { m },
  programs: { run: { capacity, maxSpeed: 100, maxAcceleration: 1000, use: ['m'] } },
})
const run = (m, rows, dt = 0.125) =>
  evaluateBehavior(planBehaviorLibrary(single(m, Math.max(1, rows.length))), 'run', rows, dt)
const swarm = {
  kind: 'swarm',
  radius: 0.75,
  spacing: 0.5,
  buckets: [3, 4, 5],
  separation: 4,
  alignment: 2,
  cohesion: 3,
}
function invalid(fn, path) {
  assert.throws(fn, e => e instanceof EffectError && e.pointer === path)
}

test('one behavior library, two programs, owned allocations and bounded workload', () => {
  const input = behaviorLibrarySchema.parse(fixture)
  const lib = createBehaviorLibrary(input, { copies: 2 })
  const { plan, stages } = lib
  invalid(() => planBehaviorLibrary(text), '')
  invalid(() => createBehaviorLibrary(text), '')
  assert.deepEqual(plan.source, fixture)
  assert.deepEqual(plan, planBehaviorLibrary(fixture, { copies: 2 }))
  assert.strictEqual(lib.bind('Murmuration', 2048), stages.Murmuration)
  assert.equal(plan.programs.Murmuration.simulation.dispatches, 5)
  assert.equal(plan.programs.Leaves.simulation.dispatches, 2)
  assert.equal(plan.programs.Leaves.cost.comparisons, 0)
  assert.equal(plan.cost.comparisons, 2 * 2048 * 2047)
  assert.equal(plan.cost.dispatches, 14)
  assert.equal(plan.cost.anchorBytes, 2 * (1 + 12 + (1 + 9)) * 4)
  assert.equal(
    plan.cost.bytes,
    Object.values(plan.programs).reduce(
      (n, p) => n + p.simulation.storageBytes + p.simulation.overheadBytes,
      0,
    ) * 2,
  )
  assert.ok(Object.isFrozen(plan.source.modules.roost))
  assert.ok(!JSON.stringify(stages).includes('body'))
  for (const group of Object.values(stages)) {
    for (const stage of group.sequence) assert.ok(lib.kernels[stage.kernel].body)
  }
  input.modules.roost.target = 'bad'
  assert.equal(plan.source.modules.roost.target, 'beacon')
  invalid(() => lib.bind('Murmuration', 2049), '/programs/Murmuration/capacity')
  invalid(() => checkBehaviorCapacity(plan, 'missing', 1), '/programs/missing')
  for (const [k, v] of Object.entries({
    maxBytes: plan.cost.bytes,
    maxDispatches: 14,
    maxComparisons: plan.cost.comparisons,
    maxInvocations: plan.cost.invocations,
  })) {
    planBehaviorLibrary(fixture, { copies: 2, [k]: v })
    invalid(() => planBehaviorLibrary(fixture, { copies: 2, [k]: v - 1 }), '/budget/' + k)
  }
  invalid(() => planBehaviorLibrary(fixture, { copies: 0 }), '/budget/copies')
  invalid(() => planBehaviorLibrary(fixture, { extra: 1 }), '/budget/extra')
})

test('authoring and core reject malformed behavior data at a source location', () => {
  const cases = [
    [d => (d.id = 'not:a/name'), '/id'],
    [d => (d.id = 'constructor'), '/id'],
    [d => (d.modules.roost.target = 'missing'), '/modules/roost/target'],
    [d => d.programs.Murmuration.use.push('shoal'), '/programs/Murmuration/use/5'],
    [d => (d.programs.Murmuration.capacity = 32768), '/programs/Murmuration/capacity'],
    [d => (d.programs.Leaves.use[0] = 'unused'), '/programs/Leaves/use/0'],
    [d => (d.programs.Leaves.use[2].weight = -1), '/programs/Leaves/use/2/weight'],
    [d => (d.modules.shoal.spacing = 1), '/modules/shoal/spacing'],
    [d => (d.modules.shoal.buckets[1] = 2), '/modules/shoal/buckets/1'],
    [d => (d.modules.shoal.maxCandidates = 0), '/modules/shoal/maxCandidates'],
    [d => (d.modules.shoal.viewCos = -1.01), '/modules/shoal/viewCos'],
    [d => (d.modules.glide.normal = [0, 0, 0]), '/modules/glide/normal'],
    [d => (d.modules.roost.stopRadius = d.modules.roost.slowRadius - 1e-9), '/modules/roost/stopRadius'],
    [d => (d.modules.roost.body = 'user WGSL'), '/modules/roost/body'],
    [d => (d.modules.avoidStem.anticipation = 11), '/modules/avoidStem/anticipation'],
    [d => (d.anchors.beacon[1] = 1e7), '/anchors/beacon/1'],
    [d => (d.programs.Leaves.use = []), '/programs/Leaves/use'],
    [d => (d.modules.updraft.from = null), '/modules/updraft/from'],
    [d => (d.modules['a~/b'] = d.modules.roost), '/modules/a~0~1b'],
  ]
  for (const [modify, path] of cases) {
    const d = structuredClone(fixture)
    modify(d)
    assert.equal(behaviorLibrarySchema.safeParse(d).success, false, path)
    invalid(() => planBehaviorLibrary(d), path)
  }
  const p = planBehaviorLibrary(fixture)
  invalid(() => evaluateBehavior(p, 'Leaves', [], 0, { beacon: [0, 0, 0] }), '/anchors/beacon')
  invalid(() => evaluateBehavior(p, 'Leaves', [point()], -1), '/dt')
  invalid(() => evaluateBehavior(p, 'Leaves', [point([1, Infinity, 0])], 0), '/particles/0/position/1')
  assert.deepEqual(evaluateBehavior(p, 'Leaves', [], 0), [])
})

test('arrive brakes, damped surfaces preserve tangents, vortex has finite extent', () => {
  const arrive = { kind: 'arrive', target: [0, 0, 0], speed: 4, response: 0.5, stopRadius: 1, slowRadius: 3 }
  const rows = run(arrive, [point([2, 0, 0]), point([0, 0, 0], [2, 0, 0]), point([0, 0, 5])])
  assert.deepEqual(
    rows.map(r => r.velocity),
    [
      [-0.5, 0, 0],
      [1.5, 0, 0],
      [0, 0, -1],
    ],
  )
  const surface = {
    kind: 'surface',
    point: [0, 0.5, 0],
    normal: [0, 4, 0],
    height: 0.25,
    stiffness: 8,
    damping: 2,
  }
  const [hover] = run(surface, [point([0, 1, 0], [3, 1, -1])])
  assert.deepEqual(hover.velocity, [3, 0.5, -1])
  const vortex = { kind: 'vortex', from: [0, -1, 0], to: [0, 1, 0], radius: 2, pull: 4, swirl: 8, lift: 3 }
  const deltas = run(vortex, [point([1, 0, 0]), point([3, 0, 0]), point([0, -2, 0]), point()])
  assert.deepEqual(
    deltas.map(r => r.acceleration),
    [
      [-0.5, 0.75, -1],
      [0, 0, 0],
      [0, 0, 0],
      [0, 3, 0],
    ],
  )
  assert.deepEqual(run({ ...vortex, to: vortex.from }, [point()])[0].acceleration, [0, 0, 0])
})

test('swept capsule detects crossings and end caps, including parallel and zero-length spines', () => {
  const obstacle = {
    kind: 'avoid',
    from: [0, -1, 0],
    to: [0, 1, 0],
    radius: 0.25,
    clearance: 0.5,
    anticipation: 1,
    strength: 6,
  }
  const swept = point([-3, 0, 0.5], [6, 0, 0])
  const rows = run(obstacle, [
    swept,
    point([-2, 1.5, 0], [4, 0, 0]),
    point([0.5, -3, 0], [0, 4, 0]),
    point(),
    point([2, 0, 0]),
  ])
  assert.deepEqual(
    rows.slice(0, 3).map(r => r.acceleration),
    [
      [0, 0, 3],
      [0, 3, 0],
      [3, 0, 0],
    ],
  )
  near(Math.hypot(...rows[3].acceleration), 6)
  near(Math.hypot(...rows[4].acceleration), 0)
  const sphere = run({ ...obstacle, to: obstacle.from }, [point([0, -1, 0]), point([0.5, -1, 0])])
  assert.deepEqual(
    sphere.map(r => r.acceleration),
    [
      [6, 0, 0],
      [3, 0, 0],
    ],
  )
  assert.deepEqual(run({ ...obstacle, anticipation: 0 }, [swept])[0].acceleration, [0, 0, 0])
})

test('three-dimensional hash matches independent all-pairs distances and accelerations', () => {
  const rows = Array.from({ length: 173 }, (_, i) =>
    point(
      [(i % 9) * 0.493 - 1.9, Math.sin(i * 0.563) * 1.671, Math.cos(i * 0.513) * 1.493],
      [(i % 7) * 0.31 - 0.5, Math.cos(i * 0.817), Math.sin(1.83 * i)],
    ),
  )
  rows.push(point([0, 0, 0]), point([0, 0, 0.125]), point([0, 0, 3.75]), point([-11.25, -6, -7.5]))
  const results = run(swarm, rows)
  let saved = 0
  for (const [i, r] of results.entries()) {
    const peers = rows.filter(
      (p, j) => j !== i && Math.hypot(...p.position.map((v, k) => v - r.position[k])) <= swarm.radius,
    )
    assert.equal(r.neighbors, peers.length)
    assert.equal(r.truncated, false)
    saved += rows.length - 1 - r.examined
    for (let k = 0; k < 3; k++) {
      let force = 0
      for (const p of peers) {
        const delta = p.position[k] - r.position[k]
        const dist = Math.hypot(...p.position.map((v, c) => v - r.position[c]))
        force += (3 * delta + 2 * (p.velocity[k] - rows[i].velocity[k])) / peers.length
        if (dist < 0.5) force -= (4 * (1 - 2 * dist) * delta) / dist
      }
      near(force, r.acceleration[k])
    }
  }
  assert.ok(saved > rows.length ** 2 * 0.4)
})

test('capped query, overlapping slots, angular visibility and overflow are explicit', () => {
  const collapsed = Array.from({ length: 9 }, () => point())
  const sample = run({ ...swarm, maxCandidates: 4 }, collapsed)
  assert.ok(sample.every(r => r.truncated && r.examined === 4 && r.neighbors === 4))
  near(sample[0].acceleration[0], -16)
  near(sample[8].acceleration[0], 16)
  assert.ok(run({ ...swarm, maxCandidates: 8 }, collapsed).every(r => !r.truncated))
  const [head] = run({ ...swarm, viewCos: 0.4 }, [
    point([0, 0, 0], [1, 0, 0]),
    point([-0.25, 0, 0]),
    point([0.75, 0, 0]),
  ])
  assert.equal(head.neighbors, 1)
  near(head.acceleration[0], 2 - 2 + 3 * 0.75)
  const large = single({ ...swarm, maxCandidates: 2048 }, 32768)
  assert.equal(planBehaviorLibrary(large).cost.comparisons, 2 ** 26)
  assert.equal(behaviorLibrarySchema.safeParse(large).success, true)
  invalid(
    () => evaluateBehavior(planBehaviorLibrary(single(swarm, 2)), 'run', collapsed, 1),
    '/programs/run/capacity',
  )
})

test('independent live scene anchors, cap enforcement, zero-time submissions and replay', () => {
  const plan = planBehaviorLibrary(fixture)
  const rows = [point([0.45, 0.25, 0.11], [2, 3, 5])]
  const evaluate = (dt, anchors) => evaluateBehavior(plan, 'Murmuration', rows, dt, anchors)[0]
  assert.deepEqual(evaluate(0).velocity, rows[0].velocity)
  const initial = evaluate(0.25)
  const moved = evaluate(0.25, { beacon: [3, 4, 5], ground: [0, -3, 0] })
  near(Math.hypot(...moved.velocity), 3)
  near(Math.hypot(...moved.acceleration), 9)
  assert.notDeepEqual(moved.velocity, initial.velocity)
  assert.deepEqual(evaluate(0.25), initial)
  assert.deepEqual(rows[0], point([0.45, 0.25, 0.11], [2, 3, 5]))
})

test('oversized grids reserve the rectangular dispatch tail on a portable device', () => {
  const d = single({ ...swarm, buckets: [23, 21, 23], maxCandidates: 64 }, 32736)
  const { cost } = planBehaviorLibrary(d)
  const liveGroups = Math.ceil(32736 / 64),
    groups = Math.ceil((23 * 21 * 23 * Math.ceil(32736 / 32)) / 64)
  assert.ok(groups > 2 * 65535 && groups % 3 !== 0)
  const needed = 64 * (3 * liveGroups + Math.ceil(groups / 3) * 3)
  assert.ok(cost.invocations >= needed)
  invalid(() => planBehaviorLibrary(d, { maxInvocations: needed - 1 }), '/budget/maxInvocations')
})

test('borrowed executor, anchor table ownership, full replacement and validation before upload', () => {
  const lib = createBehaviorLibrary(fixture)
  const p = lib.plan.programs.Murmuration
  const buffer = { size: p.cost.anchorBytes },
    tables = []
  const queue = {
    writeBuffer(resource, offset, table) {
      assert.equal(resource, buffer)
      assert.equal(offset, 0)
      tables.push(table)
    },
  }
  const executor = {
    plan: p.simulation,
    disposed: false,
    buffer(name) {
      assert.equal(name, 'scene')
      return buffer
    },
  }
  const set = (id, points = {}) => lib.setAnchors(queue, executor, id, points)
  invalid(() => set('Leaves'), '/programs/Leaves')
  invalid(() => set('Murmuration', { wrong: [0, 1, 2] }), '/anchors/wrong')
  invalid(() => set('Murmuration', { beacon: [1, 2, NaN] }), '/anchors/beacon/2')
  executor.disposed = true
  invalid(() => set('Murmuration'), '/programs/Murmuration')
  executor.disposed = false
  buffer.size -= 4
  invalid(() => set('Murmuration'), '/anchors')
  buffer.size += 4
  assert.equal(tables.length, 0)
  const beacon = [1, 2, 3]
  assert.equal(set('Murmuration', { beacon }), buffer.size)
  beacon[0] = 4
  assert.equal(set('Murmuration'), buffer.size)
  const at = 1 + p.anchors.indexOf('beacon') * 3
  assert.equal(tables.length, 2)
  assert.deepEqual(tables[0].slice(at, at + 3), new Float32Array([1, 2, 3]))
  assert.deepEqual(tables[1].slice(at, at + 3), new Float32Array(fixture.anchors.beacon))
})
