import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerformanceController, qualityKinds } from '../../src/quality/performance.ts'
import { QualityFrame } from '../../src/quality/index.ts'
import { camera, fixture, makeDefinition, emitter } from '../quality/fixture.mjs'

const only = [{ id: 'view' }]
const options = {
  levels: [1, 0.5],
  budgets: { particles: 128 },
  cooldown: 0,
  smoothing: 1,
  degradeAfter: 1,
  restoreAfter: 1,
}
const request = { id: 'a', kind: 'particles', count: 16, importance: 'detail' }

test('explicit limits, device capacities and controller shares intersect in full and adaptive modes', () => {
  const q = new QualityFrame(),
    c = new PerformanceController(options)
  const { grants } = c.plan(only)
  for (const quality of [undefined, 'adaptive', 'full']) {
    q.begin(
      [],
      { performance: grants.view, quality, budget: 1, budgets: { particles: 400, lights: 0, arcs: 30 } },
      { meshes: 3, arcs: 14 },
    )
    assert.equal(q.mode, quality ?? 'adaptive')
    for (const kind of qualityKinds) q.request({ id: kind, kind, count: 1000 })
    const stats = q.resolve()
    assert.deepEqual(stats.performance, grants.view)
    assert.deepEqual(
      qualityKinds.map(k => q.grant(k)),
      [128, 128, 0, 3, 14],
    )
  }
  q.begin([], { performance: grants.view, budget: 25 })
  assert.equal(q.limit('particles'), 25)
  q.begin()
  assert.equal(q.mode, 'full')
  assert.equal(q.limit('particles'), Infinity)
  assert.ok(!Object.hasOwn(q.resolve(), 'performance'))
  const large = new PerformanceController({ budgets: { particles: 8064 } })
  q.begin([], { performance: large.plan(only).grants.view })
  assert.equal(q.limit('particles'), 8064)
  q.dispose()
})

test('untrusted grants are validated and copied before gather', () => {
  const q = new QualityFrame(),
    c = new PerformanceController(options)
  const { view } = c.plan(only).grants
  for (const [bad, key] of [
    [null, ''],
    [{ ...view, typo: 1 }, '/typo'],
    [{ ...view, frame: 0 }, '/frame'],
    [{ ...view, library: '' }, '/library'],
    [{ ...view, detailScale: 0 }, '/detailScale'],
    [{ ...view, level: -1 }, '/level'],
    [{ ...view, budgets: {} }, '/budgets/particles'],
    [{ ...view, budgets: { ...view.budgets, lights: -1 } }, '/budgets/lights'],
  ])
    assert.throws(() => q.begin([], { performance: bad }), { pointer: '/frame/performance' + key })
  const copy = structuredClone(view)
  q.begin([], { performance: copy })
  copy.budgets.particles = 0
  copy.library = 'changed'
  assert.equal(q.limit('particles'), 128)
  assert.deepEqual(q.resolve().performance, view)
  q.dispose()
})

test('LOD moves both detail boundaries including deferred distance refinements, then restores precisely', () => {
  const q = new QualityFrame(),
    c = new PerformanceController(options)
  function draw() {
    const plan = c.plan(only)
    q.begin([], { performance: plan.grants.view })
    let refined = 0
    for (const d of [10, 10.01, 20, 20.01, 40, 40.01]) q.request({ ...request, id: String(d), distance: d })
    q.request({ ...request, id: 'primary', distance: 100, importance: 'primary' })
    q.request({
      ...request,
      id: 'lazy',
      distance: 9.9,
      distanceUpper: 10.1,
      refineDistance() {
        refined++
        return 10.1
      },
    })
    const result = q.resolve()
    const visible = [10, 10.01, 20, 20.01, 40, 40.01, 'primary', 'lazy'].map(d => q.grant(String(d)))
    return { visible, refined, counters: result.byKind.particles }
  }
  const full = draw()
  assert.deepEqual(full.visible, [16, 16, 16, 8, 8, 4, 16, 16])
  assert.equal(full.refined, 0)
  c.observe({ frame: 1, gpuMs: 20 })
  const reduced = draw()
  assert.equal(reduced.refined, 1)
  assert.equal(reduced.counters.primaryDrawn, 16)
  assert.equal(reduced.counters.thinned, 60)
  assert.equal(reduced.counters.drawn, 64)
  c.observe({ frame: 2, gpuMs: 1 })
  assert.deepEqual(draw(), full)
  q.dispose()
})

test('optional request diagnostics keep primary, group, visibility, thinning and budget loss distinct', () => {
  const q = new QualityFrame()
  assert.throws(() => q.requests(), /Resolve/)
  q.begin()
  q.request(request)
  q.resolve()
  assert.deepEqual(q.requests(), [])
  q.trace = true
  q.begin([camera()], { quality: 'adaptive', budget: 2 })
  q.request({ ...request, distance: 45, group: 'root', priority: 6 })
  q.request({ ...request, id: 'b', importance: 'primary', count: 1 })
  q.request({ ...request, id: 'c', bounds: { center: [0, 0, 3], radius: 1 } })
  q.probe('particles', 0, 0, 4, 0, 10)
  const stats = q.resolve(),
    rows = q.requests()
  assert.equal(stats.culled, 26)
  assert.ok(Object.isFrozen(rows) && rows.every(Object.isFrozen))
  assert.deepEqual(rows[0], {
    id: 'a',
    kind: 'particles',
    importance: 'detail',
    group: 'root',
    priority: 6,
    requested: 16,
    visible: 16,
    culled: 0,
    thinned: 12,
    drawn: 1,
    budgeted: 15,
  })
  assert.equal(rows[1].drawn, 1)
  assert.equal(rows[2].culled, 16)
  q.begin()
  q.resolve()
  assert.deepEqual(q.requests(), [])
  q.dispose()
  assert.equal(rows[0].thinned, 12)
})

test('64 and 128 moving plays share primary and detail grants without timing changes or pool growth', t => {
  for (const n of [64, 128]) {
    const doc = makeDefinition(4, false)
    doc.layers.extra = emitter('detail')
    doc.layers.extra.settings.motion.speed = [0.01, 0.2]
    doc.timeline.extra = { kind: 'burst', layer: 'extra', count: 28 }
    const f = fixture(doc, { maxPlays: n, maxParticles: 32 * n })
    t.after(() => f.dispose())
    const handles = Array.from({ length: n }, (_, i) =>
      f.play('id' + i, ((i % 16) - 7.5) * 0.3, ((i % 8) - 3.5) * 0.3, -8),
    )
    const c = new PerformanceController({ ...options, budgets: { particles: 24 * n } })
    const q = f.renderer.quality
    q.reserve(n * 2, 1)
    let capacity
    for (let i = 0; i < 12; i++) {
      const plan = c.plan(only)
      f.player.update(0.02)
      const stats = f.renderer.draw(i % 2 ? f.entries.toReversed() : f.entries, {
        clock: 0.02 * (i + 1),
        step: 1 / 60,
        views: [f.view],
        performance: plan.grants.view,
      })
      const expected = i >= 3 && i < 8 ? 12 : 24
      assert.equal(stats.quality.drawn, expected * n)
      assert.equal(stats.quality.primaryDrawn, 4 * n)
      for (const row of stats.particles.entries)
        assert.equal(row.drawn, row.layer === 'burst' ? 4 : expected - 4)
      assert.ok(handles.every(h => Math.abs(h.time - 0.02 * (i + 1)) < 1e-6))
      const next = {
        resources: q.resources,
        stagingBytes: stats.particles.stagingBytes,
        poolBytes: stats.particles.poolBytes,
      }
      if (capacity) assert.deepEqual(next, capacity)
      else capacity = next
      c.observe({ frame: plan.frame, cpuMs: i >= 2 && i < 7 ? 24 : 1 })
    }
    assert.equal(c.level, 0)
    f.dispose()
    assert.ok(Object.values(q.resources).every(n => n === 0))
  }
})
