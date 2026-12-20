import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EffectError } from '../../src/error.ts'
import {
  PerformanceController,
  adaptiveBudgets,
  performanceDemand,
  qualityKinds,
} from '../../src/quality/performance.ts'

const only = [{ id: 'view' }]
function reject(fn, path) {
  assert.throws(fn, error => error instanceof EffectError && error.pointer === path, path)
}

test('the controller validates settings, library records and samples before changing state', () => {
  for (const [options, pointer] of [
    [null, ''],
    [new Date(), ''],
    [{ 'a~/': 0 }, '/a~0~1'],
    [{ levels: null }, '/levels'],
    [{ levels: [] }, '/levels'],
    [{ levels: [0.5] }, '/levels/0'],
    [{ levels: [1, 1] }, '/levels/1'],
    [{ levels: [1].concat(Array(1), 0.2) }, '/levels/1'],
    [{ levels: [1, 0] }, '/levels/1'],
    [{ smoothing: 0 }, '/smoothing'],
    [{ restoreBelow: 1 }, '/restoreBelow'],
    [{ budgets: null }, '/budgets'],
    [{ budgets: { trails: 1 } }, '/budgets/trails'],
    [{ budgets: { particles: 1.5 } }, '/budgets/particles'],
    [{ budgets: { lights: undefined } }, '/budgets/lights'],
    [{ targetCpuMs: 0 }, '/targetCpuMs'],
    [{ targetGpuMs: Infinity }, '/targetGpuMs'],
    [{ targetQueueMs: NaN }, '/targetQueueMs'],
    [{ degradeAfter: 0 }, '/degradeAfter'],
    [{ restoreAfter: 1.25 }, '/restoreAfter'],
    [{ cooldown: -1 }, '/cooldown'],
  ])
    reject(() => new PerformanceController(options), '/performance' + pointer)
  const controller = new PerformanceController()
  for (const [input, path] of [
    [null, ''],
    [Array(4097), ''],
    [[null], '/0'],
    [[{}], '/0/id'],
    [[{ id: '' }], '/0/id'],
    [[...only, ...only], '/1/id'],
    [[{ id: 'x', name: 'port' }], '/0/name'],
    [[{ id: 'a', priority: NaN }], '/0/priority'],
    [[{ id: 'a', demand: { arcs: -1 } }], '/0/demand/arcs'],
    [[{ id: 'a', limits: { arcs: null } }], '/0/limits/arcs'],
    [[{ id: 'a', demand: { lights: 0 }, primary: { lights: 1 } }], '/0/primary/lights'],
  ])
    reject(() => controller.plan(input), '/libraries' + path)
  assert.equal(controller.frame, 0)
  const { frame } = controller.plan(only)
  for (const [sample, path] of [
    [null, ''],
    [{ frame }, ''],
    [{ frame, cpuMs: '1' }, '/cpuMs'],
    [{ frame, gpuMs: -1 }, '/gpuMs'],
    [{ frame, queueMs: NaN }, '/queueMs'],
    [{ frame, gpuMs: 1, queueMs: 1 }, '/queueMs'],
    [{ frame: 2, cpuMs: 0 }, '/frame'],
    [{ frame: 0, cpuMs: 1 }, '/frame'],
    [{ frame, fps: 60 }, '/fps'],
  ])
    reject(() => controller.observe(sample), '/sample' + path)
  assert.ok(controller.observe({ frame, cpuMs: 0 }))
  assert.equal(controller.plan(only).stats.accepted, 1)
})

test('immutable snapshots, independent hosts, and safe arbitrary library names', () => {
  const options = { levels: [1, 0.8], budgets: { particles: 77, lights: 0 }, degradeAfter: 1 }
  const a = new PerformanceController(options),
    b = new PerformanceController()
  options.budgets.particles = 1
  options.levels[1] = 0.25
  const input = [{ id: '__proto__' }, { id: 'constructor' }]
  const p = a.plan(input)
  assert.equal(Object.getPrototypeOf(p.grants), null)
  assert.equal(p.grants[input[0].id].budgets.particles, 39)
  assert.equal(p.grants.constructor.budgets.particles, 38)
  assert.equal(p.stats.granted.lights, 0)
  assert.equal(p.stats.budgets.meshes, adaptiveBudgets.meshes)
  for (const value of [
    p,
    p.grants,
    p.stats,
    p.stats.budgets,
    p.stats.granted,
    p.grants.constructor,
    p.grants[input[0].id].budgets,
    p.stats.averages,
  ])
    assert.ok(Object.isFrozen(value))
  const observed = { frame: p.frame, cpuMs: 17, gpuMs: 10 }
  a.observe(observed)
  observed.cpuMs = 0
  const degraded = a.plan(input)
  assert.equal(degraded.stats.level, 1)
  assert.equal(degraded.stats.budgets.particles, 62)
  assert.equal(degraded.stats.sample.cpuMs, 17)
  assert.equal(p.stats.level, 0)
  assert.equal(p.stats.sample, undefined)
  assert.equal(b.plan(only).stats.level, 0)
  assert.equal(a.plan([]).stats.granted.particles, 0)
})

test('host accessors are captured once and the old level cannot bias a fresh measurement', () => {
  let calls = 0
  const c = new PerformanceController({ targetCpuMs: 10, smoothing: 0.01, degradeAfter: 1, cooldown: 0 })
  const first = c.plan([
    {
      id: 'live',
      demand: {
        get particles() {
          return ++calls === 1 ? 12 : 1e9
        },
      },
    },
  ])
  assert.equal(calls, 1)
  assert.equal(first.grants.live.budgets.particles, 12)
  c.observe({ frame: first.frame, cpuMs: 150 })
  const next = c.plan(only)
  assert.equal(next.stats.level, 1)
  assert.equal(next.stats.averages.cpuMs, 150)
  c.observe({ frame: next.frame, cpuMs: 9 })
  const stable = c.plan(only)
  assert.equal(stable.stats.averages.cpuMs, 9)
  assert.equal(stable.stats.level, 1)
})

test('exponential smoothing, sustained pressure, cool-down and opposite hysteresis restore one step at a time', () => {
  function run() {
    const c = new PerformanceController({
      levels: [1, 0.5, 0.25],
      targetCpuMs: 10,
      targetGpuMs: 5,
      targetQueueMs: 20,
      smoothing: 0.5,
      degradeAfter: 2,
      restoreAfter: 3,
      cooldown: 2,
      restoreBelow: 0.7,
    })
    const steps = []
    let plan = c.plan(only)
    function measure(cpuMs, gpuMs, queueMs) {
      assert.ok(c.observe({ frame: plan.frame, cpuMs, gpuMs, queueMs }))
      plan = c.plan(only)
      steps.push(plan.stats)
      return plan.stats
    }
    assert.equal(measure(5, 1).pressure, 0.5)
    assert.equal(measure(5, 11).averages.gpuMs, 6)
    assert.equal(c.level, 0)
    const degraded = measure(5, 9)
    assert.equal(degraded.bottleneck, 'gpu')
    assert.equal(degraded.decision, 'degrade')
    assert.equal(degraded.cooldown, 2)
    assert.equal(measure(25).cooldown, 1)
    assert.equal(measure(25).cooldown, 0)
    assert.equal(measure(25).above, 1)
    assert.equal(measure(25).level, 2)
    for (let i = 0; i < 100; i++) assert.equal(measure(undefined, undefined, i % 2 ? 17 : 19).level, 2)
    assert.equal(plan.stats.bottleneck, 'queue')
    assert.equal(plan.stats.changes, 2)
    assert.equal(measure(0, 0).below, 1)
    assert.equal(measure(0, 0).below, 2)
    assert.equal(measure(0, 0).decision, 'restore')
    for (let i = 0; i < 4; i++) assert.equal(measure(0, 0).level, 1)
    assert.equal(measure(0, 0).level, 0)
    for (let i = 0; i < 50; i++) assert.equal(measure(0, 0).level, 0)
    assert.equal(plan.stats.changes, 4)
    return steps
  }
  assert.deepEqual(run(), run())
})

test('no oscillation at the target and no stale decisions from reordered, duplicate or pre-reset frames', () => {
  const c = new PerformanceController({ targetCpuMs: 10, smoothing: 1, degradeAfter: 2, cooldown: 0 })
  for (let i = 0; i < 512; i++) {
    c.observe({ frame: c.plan(only).frame, cpuMs: i % 2 ? 9.95 : 10.05 })
    assert.equal(c.level, 0)
  }
  const frames = Array.from({ length: 5 }, () => c.plan(only).frame)
  const observe = i => c.observe({ frame: frames[i], cpuMs: 50 })
  assert.ok(observe(1))
  assert.equal(observe(0), false)
  assert.equal(observe(1), false)
  assert.ok(observe(2))
  assert.equal(observe(3), false)
  assert.equal(observe(4), false)
  const plan = c.plan(only)
  assert.equal(plan.stats.level, 1)
  assert.equal(plan.stats.stale, 4)
  assert.equal(plan.stats.changes, 1)
  assert.equal(c.plan(only).stats.decision, 'hold')
  c.reset()
  assert.equal(c.observe({ frame: plan.frame, cpuMs: 100 }), false)
  const fresh = c.plan(only)
  assert.ok(fresh.frame > plan.frame)
  assert.equal(fresh.stats.level, 0)
  assert.equal(fresh.stats.accepted, 0)
  assert.equal(fresh.stats.bottleneck, 'none')
})

test('primary before priority before detail, with unused local capacity returned to peers', () => {
  const c = new PerformanceController({
    budgets: { particles: 13, lights: 9, arcs: 7, ribbons: 8, meshes: 9 },
  })
  const plan = c.plan([
    {
      id: 'hero',
      priority: 9,
      demand: { particles: 10, lights: 12 },
      primary: { particles: 2 },
      limits: { particles: 7, lights: 1 },
    },
    { id: 'guest', priority: -5, demand: { particles: 10, lights: 2 }, primary: { particles: 6, lights: 2 } },
    { id: 'bg', demand: { particles: 10, lights: 15 }, primary: {}, limits: { lights: 5 } },
  ])
  assert.equal(plan.grants.hero.budgets.particles, 7)
  assert.equal(plan.grants.guest.budgets.particles, 6)
  assert.equal(plan.grants.bg.budgets.particles, 0)
  assert.equal(plan.grants.guest.budgets.lights, 2)
  assert.equal(plan.grants.hero.budgets.lights, 1)
  assert.equal(plan.grants.bg.budgets.lights, 5)
  assert.deepEqual(plan.stats.granted, { particles: 13, lights: 8, arcs: 0, ribbons: 0, meshes: 0 })
})

test('a one-slot shortage rotates over the eligible peers at 64 and 128, independent of request order', () => {
  for (const n of [64, 128]) {
    const rows = Array.from({ length: n }, (_, i) => ({ id: 'lib' + i }))
    rows.push({ id: 'disabled', limits: Object.fromEntries(qualityKinds.map(k => [k, 0])) })
    const reversed = rows.toReversed()
    const options = { budgets: { particles: 1, lights: 3, arcs: n + 1, ribbons: 0, meshes: n * 2 } }
    const c = new PerformanceController(options),
      d = new PerformanceController(options)
    const sums = Array.from({ length: n }, () => Object.fromEntries(qualityKinds.map(k => [k, 0])))
    for (let frame = 0; frame < n; frame++) {
      const a = c.plan(frame % 2 ? reversed : rows),
        b = d.plan(frame % 2 ? rows : reversed)
      assert.deepEqual(a, b)
      assert.deepEqual(a.stats.granted, options.budgets)
      for (let i = 0; i < n; i++) for (const k of qualityKinds) sums[i][k] += a.grants['lib' + i].budgets[k]
    }
    for (const total of sums) assert.deepEqual(total, options.budgets)
  }
})

test('max-min split agrees with an independent one-slot-at-a-time implementation', () => {
  let state = 459761
  const random = max => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % max
  for (let trial = 0; trial < 400; trial++) {
    const cap = random(80)
    const requests = Array.from({ length: 1 + random(16) }, (_, i) => {
      const count = random(23)
      return {
        id: 'lib' + String(i).padStart(2, '0'),
        priority: random(3),
        demand: { particles: count },
        primary: { particles: random(count + 1) },
        limits: { particles: random(20) },
      }
    })
    const expected = new Map(requests.map(row => [row.id, 0]))
    let remaining = cap
    for (const tier of ['primary', 'demand'])
      for (const priority of [2, 1, 0]) {
        let changed
        do {
          changed = false
          for (const { id, priority: p, limits, ...row } of requests) {
            if (
              remaining &&
              priority === p &&
              expected.get(id) < Math.min(row[tier].particles, limits.particles)
            ) {
              expected.set(id, expected.get(id) + 1)
              remaining--
              changed = true
            }
          }
        } while (changed)
      }
    const c = new PerformanceController({ budgets: { particles: cap } })
    const plan = c.plan(requests.toReversed())
    assert.equal(plan.stats.granted.particles, cap - remaining)
    for (const [id, n] of expected)
      assert.equal(plan.grants[id].budgets.particles, n, 'trial ' + trial + ' ' + id)
  }
})

test('bounded claim count and safe integer demand avoid work proportional to particle count', () => {
  const max = Number.MAX_SAFE_INTEGER
  const c = new PerformanceController({ budgets: { particles: max } })
  const rows = Array.from({ length: 4096 }, (_, i) => ({ id: String(i), demand: { particles: max } }))
  const { grants } = c.plan(rows)
  const counts = Object.values(grants).map(g => g.budgets.particles)
  assert.equal(
    counts.reduce((a, b) => a + b, 0),
    max,
  )
  assert.equal(Math.max(...counts) - Math.min(...counts), 1)
})

test('prior visibility is independent of a zero drawn grant', () => {
  const byKind = Object.fromEntries(qualityKinds.map(k => [k, { visible: 100, primary: 49, drawn: 0 }]))
  const request = performanceDemand({ byKind })
  const plan = new PerformanceController().plan([{ id: 'live', ...request }])
  assert.equal(plan.grants.live.budgets.particles, 100)
  assert.equal(request.primary.particles, 49)
})
