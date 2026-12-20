import assert from 'node:assert/strict'
import { test } from 'node:test'
import { qualityKinds } from '../../src/quality/index.ts'
import { camera, emitter, fixture, makeDefinition } from './fixture.mjs'

function scene(t, ...args) {
  const f = fixture(...args)
  t.after(() => f.dispose())
  function draw(options = {}, entries = f.entries) {
    return f.renderer.draw(entries, {
      clock: 0.03,
      step: 0.03,
      quality: 'adaptive',
      views: [f.view],
      ...options,
    })
  }
  return { ...f, draw }
}

function assertSubmissions(stats) {
  const { byKind } = stats.quality
  assert.equal(stats.particles.alive, byKind.particles.requested)
  assert.equal(stats.particles.culled, byKind.particles.culled)
  assert.equal(stats.particles.budgeted, byKind.particles.budgeted)
  assert.equal(stats.particles.submitted + stats.particles.trailHeads, byKind.particles.drawn)
  assert.equal(stats.ribbons.submitted, byKind.ribbons.drawn)
  for (const kind of ['arcs', 'lights', 'meshes']) assert.equal(stats.windows[kind], byKind[kind].drawn)
  assert.equal(stats.quality.requested, stats.quality.drawn + stats.quality.culled + stats.quality.budgeted)
}

test('all five renderer outputs respect camera union, per-kind caps, play priority and cleanup', t => {
  const f = scene(t, makeDefinition(32), {
    maxParticles: 17,
    maxMeshes: 2,
    maxArcs: 3,
    maxLights: 2,
    maxRibbons: 4,
  })
  f.play('far-priority', 0, 0, 15, 100)
  f.play('near', 0, 0, -6)
  f.play('mid', 0, 0, -12)
  f.play('low', 0, 0, -3, -1)
  f.player.update(0.03)
  const budgets = { particles: 50, meshes: 7, arcs: 2, lights: 1, ribbons: 2 }
  const one = f.draw({ budgets })
  assertSubmissions(one)
  assert.equal(one.quality.culled, 36)
  assert.deepEqual(
    one.particles.entries.map(r => r.drawn),
    [0, 9, 8, 0],
  )
  assert.equal(one.particles.calls, 1)
  assert.equal(one.particles.capacity >= 17, true)
  assert.equal(one.windows.arcs, 2)
  assert.equal(one.windows.lights, 1)
  assert.equal(one.windows.meshes, 2)
  assert.equal(one.ribbons.submitted, 2)
  const back = camera()
  back.rotation.y = Math.PI
  const both = f.draw({ views: [f.view, back], budgets })
  assertSubmissions(both)
  assert.equal(both.quality.culled, 0)
  assert.deepEqual(
    both.particles.entries.map(r => r.drawn),
    [17, 0, 0, 0],
  )
  const again = f.draw({ views: [back, f.view], budgets }, f.entries.toReversed())
  assert.deepEqual(again.quality, both.quality)
  assert.deepEqual(
    again.particles.entries.map(r => r.drawn),
    [0, 0, 0, 17],
  )
  const full = f.draw({ quality: 'full' })
  assertSubmissions(full)
  assert.equal(full.quality.culled, 0)
  for (const kind of qualityKinds) assert.equal(full.quality.byKind[kind].drawn, f.renderer.limits[kind])
  const off = f.draw({ budgets: Object.fromEntries(qualityKinds.map(k => [k, 0])) })
  assertSubmissions(off)
  assert.equal(off.totalCalls, 0)
  assert.equal(off.quality.drawn, 0)
  assert.equal(off.quality.budgeted, 108)
  assert.equal(f.draw().quality.drawn, 17 + 2 + 3 + 2 + 3)
  const none = f.draw({}, [])
  assertSubmissions(none)
  assert.equal(none.totalCalls, 0)
  assert.equal(none.quality.requested, 0)
  assert.equal(none.ribbons.histories, 0)
  f.renderer.dispose()
  assert.equal(f.renderer.root.children.length, 0)
  for (const n of Object.values(f.renderer.quality.resources)) assert.equal(n, 0)
  assert.throws(() => f.draw(), /disposed/)
})

test('nested children share their root quota even when the other play has only one layer', t => {
  const child = makeDefinition(20, false)
  child.id = 'nested'
  const parent = makeDefinition(20, false)
  parent.signals = { open: {} }
  parent.parts = { a: { effect: 'nested', on: 'open' }, b: { effect: 'nested', on: 'open' } }
  const f = scene(t, parent, {}, [child])
  f.play('x', 0, 0, -10).sendEvent('open', { id: 'nested' })
  f.play('y', 0, 0, -10)
  f.player.update(0.03)
  for (const entries of [f.entries, f.entries.toReversed()]) {
    const result = f.draw({ budget: 12 }, entries)
    const { batches } = result.particles
    assert.equal(result.quality.primary, 80)
    assert.equal(result.quality.primaryDrawn, 12)
    assert.equal(batches.find(b => b.play === 'y').drawn, 6)
    assert.deepEqual(
      batches.filter(b => b.play !== 'y').map(b => b.drawn),
      [2, 2, 2],
    )
  }
})

test('particle culling happens per live particle within a single dispersed layer before grants', t => {
  const source = makeDefinition(256, false)
  const profile = source.layers.burst.settings
  profile.motion.shape = { kind: 'box', offset: [0, 0, 0], angles: [0, 0, 0], scale: [60, 0.01, 0.01] }
  const f = scene(t, source)
  f.play('only', 0, 0, -5)
  f.player.update(0.03)
  const full = f.draw({ quality: 'full' })
  assert.equal(full.particles.submitted, 256)
  const mesh = f.renderer.particles.root.children[0]
  const center = () => mesh.geometry.getAttribute('fxCenter')
  // A 90-degree camera looking down negative Z. At each side plane a sprite
  // of width .2 intersects out to .2 along the horizontal axis.
  const inView = i => Math.abs(center().getX(i)) <= -center().getZ(i) + 0.205
  const n = Array.from({ length: 256 }, (_, i) => inView(i)).filter(Boolean).length
  assert.ok(n > 9 && n < 250)
  const all = f.draw()
  assertSubmissions(all)
  assert.equal(all.particles.submitted, n)
  assert.equal(all.particles.culled, 256 - n)
  const limited = f.draw({ budget: 9 })
  assertSubmissions(limited)
  assert.equal(limited.particles.submitted, 9)
  assert.equal(limited.particles.culled, 256 - n)
  assert.equal(limited.particles.budgeted, n - 9)
  assert.equal(mesh.geometry.instanceCount, 9)
  for (let i = 0; i < 9; i++) assert.ok(inView(i))
})

test('live distance thinning, world scale and bounds protect legitimate edge candidates', t => {
  const source = makeDefinition(9, false)
  source.layers.burst.settings.importance = 'detail'
  const f = scene(t, source)
  f.play('near', 0, 0, -5)
  f.play('mid', 0, 0, -25)
  f.play('far', 0, 0, -55)
  f.play('wide', 5.65, 0, -5, 0, 10)
  f.play('tiny', 5.65, 0, -5)
  f.player.update(0.03)
  const adaptive = f.draw()
  assert.deepEqual(
    adaptive.particles.entries.map(e => e.drawn),
    [9, 5, 3, 9, 0],
  )
  assert.equal(adaptive.quality.culled, 9)
  assert.equal(adaptive.quality.thinned, 10)
  assert.equal(f.draw({ quality: 'full' }).particles.submitted, 45)
})

test('off-centre reticle corners and wide trail heads remain eligible at the frustum edge', t => {
  const source = makeDefinition(1, true)
  source.layers.mesh = { type: 'mesh', settings: { shape: 'reticle' }, inputs: { scale: 1 } }
  source.layers.burst.settings.output.shape = {
    kind: 'trail',
    lifetime: 1,
    minVertexDistance: 0,
    space: 'world',
    dieWithParticles: true,
    sizeAffectsWidth: false,
    inheritParticleColor: true,
    width: [
      [0, 3],
      [1, 3],
    ],
  }
  const f = scene(t, source)
  f.play('grazing', 6.7, 0, -5)
  f.play('outside', 9, 0, -5)
  f.player.update(0.03)
  const stats = f.draw()
  assert.equal(stats.windows.meshes, 1)
  assert.equal(stats.particles.trailHeads, 1)
  assert.equal(stats.trails.histories, 1)
  assert.equal(stats.quality.byKind.meshes.culled, 1)
  assert.equal(stats.quality.byKind.particles.culled, 1)
})

test('all zero pool sizes in full mode still report alive units and retain no granted histories', t => {
  const f = scene(t, makeDefinition(12), {
    maxParticles: 0,
    maxArcs: 0,
    maxMeshes: 0,
    maxLights: 0,
    maxRibbons: 0,
    maxTrails: 0,
  })
  f.play('empty', 0, 0, -10)
  f.player.update(0.03)
  const stats = f.draw({ quality: 'full' })
  assertSubmissions(stats)
  assert.equal(stats.quality.requested, 16)
  assert.equal(stats.quality.budgeted, 16)
  assert.equal(stats.totalCalls, 0)
  assert.equal(stats.ribbons.histories, 0)
  assert.equal(stats.trails.histories, 0)
})

test('Hermite size extrema and velocity-driven streaks keep a visually intersecting layer', t => {
  const source = makeDefinition(1, false)
  source.layers.peak = emitter()
  source.layers.peak.settings.lifetime = 1
  source.layers.peak.settings.output.size = [
    [0, 1, 0, 36],
    [1, 1, -36, 0],
  ]
  source.layers.streak = emitter()
  source.layers.streak.settings.output.shape = { kind: 'stretched', length: 1, speed: 1 }
  source.layers.streak.settings.motion.velocity = {
    linear: [12, 0, 0],
    orbital: [0, 0, 0],
    center: [0, 0, 0],
    radial: 0,
    multiplier: 1,
  }
  for (const layer of ['peak', 'streak']) source.timeline[layer] = { kind: 'burst', layer, count: 1 }
  const f = scene(t, source)
  f.play('fringe', 5.9, 0, -5)
  f.player.update(0.5)
  const result = f.draw({ clock: 0.5 })
  const hits = Object.fromEntries(result.particles.entries.map(e => [e.layer, e.drawn]))
  assert.deepEqual(hits, { burst: 0, peak: 1, streak: 1 })
})

test('ribbon culling includes unexpired swept history and expires it by play time', t => {
  const f = scene(t, makeDefinition(1, true))
  let x = 0
  const h = f.player.play(f.program, {
    origin: [0, 0, -10],
    bindings: {
      from: () => [x, 0, -10],
      to: () => [x + 1, 0, -10],
    },
  })
  f.entries.push({
    id: 'moving',
    program: f.program,
    get frame() {
      return h.frame
    },
  })
  f.player.update(0.01)
  assert.equal(f.draw({ clock: 0.01 }).ribbons.submitted, 1)
  x = 100
  f.player.update(0.02)
  const crossing = f.draw()
  assert.equal(crossing.ribbons.submitted, 1)
  assert.equal(crossing.quality.byKind.ribbons.culled, 0)
  f.player.update(0.18)
  const gone = f.draw({ clock: 0.21 })
  assert.equal(gone.ribbons.submitted, 0)
  assert.equal(gone.quality.byKind.ribbons.culled, 1)
})

test('primary guarantees survive play reversal and a high-priority detail competitor', t => {
  const source = makeDefinition(20, false)
  source.layers.fine = emitter('detail')
  source.timeline.fine = { kind: 'burst', layer: 'fine', count: 40 }
  const f = scene(t, source)
  f.play('essential', 0, 0, -55, -5)
  f.play('detail', 0, 0, -4, 99)
  f.player.update(0.03)
  const visible = (id, layer) => (id === 'essential' ? layer === 'burst' : layer === 'fine')
  for (const order of [f.entries, f.entries.toReversed()]) {
    for (const budget of [10, 20, 29]) {
      const result = f.draw({ budget, visible }, order)
      assert.equal(result.quality.primaryDrawn, Math.min(20, budget))
      assert.equal(result.quality.drawn, budget)
      const byPlay = Object.fromEntries(result.particles.batches.map(b => [b.play, b.drawn]))
      assert.equal(byPlay.essential, Math.min(20, budget))
      assert.equal(byPlay.detail, Math.max(0, budget - 20))
    }
  }
})

test('repeated renderer teardown releases pooled quality records and owned geometry exactly once', () => {
  const released = []
  for (let i = 0; i < 8; i++) {
    const f = fixture(makeDefinition(64), { maxParticles: 128, maxArcs: 4, maxRibbons: 4 })
    try {
      f.play('visible', 0, 0, -8)
      f.play('hidden', 0, 0, 8)
      f.player.update(0.03)
      f.renderer.quality.reserve(12, 2)
      const stats = f.renderer.draw(f.entries, {
        clock: 0.03,
        step: 0.03,
        quality: 'adaptive',
        budget: 17,
        views: [f.view],
      })
      assertSubmissions(stats)
      const owned = new Map()
      f.renderer.root.traverse(obj => {
        if (!obj.isMesh) return
        for (const item of [obj.geometry, ...[obj.material].flat()]) {
          if (owned.has(item)) continue
          owned.set(item, 0)
          item.addEventListener('dispose', () => owned.set(item, owned.get(item) + 1))
        }
      })
      assert.ok(owned.size >= 8)
      f.renderer.dispose()
      f.renderer.dispose()
      assert.ok([...owned.values()].every(n => n === 1))
      assert.ok(Object.values(f.renderer.quality.resources).every(n => n === 0))
      assert.equal(f.renderer.particles.groups.size, 0)
      assert.equal(f.renderer.ribbons.meshes.size, 0)
      released.push(owned.size)
    } finally {
      f.dispose()
    }
  }
  assert.equal(new Set(released).size, 1)
})
