import assert from 'node:assert/strict'
import { test } from 'node:test'
import { camera, emitter, fixture, makeDefinition } from './fixture.mjs'

function circle() {
  return {
    kind: 'circle',
    radius: 0.9,
    scale: [1, 1, 1],
    angles: [0, 0, 0],
    offset: [0, 0, 0],
    arc: 6.28,
    thickness: 0.01,
  }
}
function orbit() {
  return { linear: [0, 0, 0], orbital: [0, 0, 1], center: [0, 0, 0], radial: 0.5, multiplier: 1 }
}

test('fully contained detail orbits choose the precise side of both distance thresholds', t => {
  const source = makeDefinition(50, false),
    profile = source.layers.burst.settings
  profile.importance = 'detail'
  profile.lifetime = 0.8
  profile.motion.shape = circle()
  profile.motion.velocity = orbit()
  const f = fixture(source)
  t.after(() => f.dispose())
  const z = [-19.9, -20.5, -21.2, -39.9, -40.5]
  for (const value of z) f.play(String(value), 0, 0, value)
  f.player.update(0.1)
  const opts = { quality: 'adaptive', clock: 0.1, step: 1 / 60, views: [f.view] }
  const fast = f.renderer.draw(f.entries, opts)
  f.renderer.quality.classify = () => 'intersect'
  const control = f.renderer.draw(f.entries, opts)
  assert.deepEqual(
    fast.particles.entries.map(e => e.drawn),
    [50, 25, 25, 25, 13],
  )
  assert.deepEqual(fast.particles.entries, control.particles.entries)
  assert.deepEqual(fast.quality, control.quality)
})

function population(source) {
  const f = fixture(source)
  for (let i = 0; i < 20; i++) {
    const z = [-20.5, -18, -40.5, -42, 8][i % 5]
    const x = i % 4 === 0 ? -z - 1 : (i % 3) * 0.55
    f.play('population' + i, x, 0, z, 0, 1)
    f.entries[i].seed = Math.imul(i + 1, 123456789) >>> 0
  }
  return f
}

function streams(renderer, control) {
  const meshes = renderer.particles.root.children,
    expected = control.particles.root.children
  assert.equal(meshes.length, expected.length)
  for (let i = 0; i < meshes.length; i++) {
    const read = mesh => {
      const g = mesh.geometry
      const stream = g.getAttribute('fxCenter').data
      return Buffer.from(stream.array.buffer, stream.array.byteOffset, g.instanceCount * stream.stride * 4)
    }
    assert.ok(read(meshes[i]).equals(read(expected[i])), 'stream ' + i)
  }
}

test('deferred mixed-layer draws match every staged float through movement, deaths, partial grants and seeks', () => {
  const source = makeDefinition(5, false)
  source.layers.more = emitter('detail')
  source.layers.streak = emitter('detail')
  source.timeline.more = { kind: 'burst', layer: 'more', every: 0.031, duration: 3, count: 2 }
  source.timeline.streak = { kind: 'burst', layer: 'streak', every: 0.013, duration: 3, count: 3 }
  source.timeline.start.every = 0.112
  source.timeline.start.duration = 3
  for (const { settings: e } of Object.values(source.layers)) {
    e.lifetime = [0.22, 0.42]
    e.startSize = [0.02, 0.18]
    e.motion.speed = [-0.25, 0.5]
    e.motion.gravity = [0, -0.4, 0]
    e.motion.shape = circle()
    e.motion.velocity = { ...orbit(), orbital: [0, 0.6, 4.5], linear: [0, 0, -0.28], radial: 1.25 }
  }
  source.layers.streak.settings.output.shape = { kind: 'stretched', length: 5, speed: 0.08 }
  const f = population(source),
    control = population(source)
  control.renderer.quality.classify = () => 'intersect'
  const other = camera()
  other.position.set(25, 0, 10)
  let time = 0,
    refined = 0,
    skipped = 0,
    accepted = 0,
    rejected = 0,
    tested = 0
  try {
    for (let i = 0; i < 48; i++) {
      const step = i % 13 === 0 ? 0 : 1 / 60
      const dt = i % 17 === 0 ? 0.094 : i % 11 === 0 ? 0 : step
      time += dt
      f.view.position.x = Math.sin(i * 0.2) * 0.75
      const opts = {
        clock: time,
        step,
        quality: 'adaptive',
        views: i % 5 === 0 ? [other, f.view] : [f.view],
        budget: [0, 5, 62, 128, 201, 550, 3333][i % 7],
      }
      function draw(scene) {
        scene.player.update(dt)
        for (const [index, entry] of scene.entries.entries()) {
          const angle = 0.06 * i + 0.3 * index
          entry.scale = 1 + Math.sin(angle) * 0.12
          entry.quaternion = [0, Math.sin(angle), 0, Math.cos(angle)]
        }
        return scene.renderer.draw(i % 2 ? scene.entries : scene.entries.toReversed(), opts)
      }
      const optimized = draw(f),
        reference = draw(control),
        p = optimized.particles
      assert.deepEqual(optimized.quality, reference.quality, 'frame ' + i)
      assert.deepEqual(p.entries, reference.particles.entries, 'frame ' + i)
      assert.deepEqual(p.batches, reference.particles.batches, 'frame ' + i)
      assert.equal(p.motionSamples + p.motionSkipped, p.alive)
      assert.equal(p.coarseVisible + p.coarseCulled + p.preciseTests, p.alive)
      streams(f.renderer, control.renderer)
      skipped += p.motionSkipped
      accepted += p.coarseVisible
      rejected += p.coarseCulled
      tested += p.preciseTests
      refined += p.distanceRefined
    }
    assert.ok(skipped > 0 && accepted > 0 && rejected > 0 && tested > 0 && refined > 0)
  } finally {
    f.dispose()
    control.dispose()
  }
})

test('nonlinear or data-driven changes use precise per-particle visibility', t => {
  const source = makeDefinition(20, false)
  source.layers.noisy = emitter()
  source.layers.noisy.settings.motion.noise = { frequency: 1, strength: 1, scroll: 1, damping: true }
  source.timeline.noisy = { kind: 'burst', layer: 'noisy', count: 20 }
  const f = fixture(source)
  t.after(() => f.dispose())
  f.play('offset', 0, 0, 10)
  f.player.update(0.03)
  const opts = { clock: 0.03, step: 1 / 60, quality: 'adaptive', views: [f.view] }
  const ordinary = f.renderer.draw(f.entries, opts)
  assert.equal(ordinary.particles.culled, 40)
  assert.equal(ordinary.particles.coarseCulled, 20)
  assert.equal(ordinary.particles.preciseTests, 20)
  const entry = f.entries[0]
  const data = {
    particle(_burst, index) {
      return { offset: [0, 0, index % 2 ? -20 : 0], size: 1, gain: 1, tint: [1, 1, 1] }
    },
  }
  const dynamic = f.renderer.draw([{ ...entry, frame: { ...entry.frame, data } }], opts)
  assert.equal(dynamic.particles.culled, 20)
  assert.equal(dynamic.particles.submitted, 20)
  assert.equal(dynamic.particles.preciseTests, 40)
})

test('adaptive root ties use active emission anchors through opposing local poses', t => {
  const source = makeDefinition(12, false)
  source.layers.burst.settings.motion.position = [0, 0, 10]
  const f = fixture(source)
  t.after(() => f.dispose())
  // The closer anchor actually emits farther away after rotation.
  f.play('nearAnchor', 0, 0, -5)
  f.play('nearParticle', 0, 0, -14)
  f.entries[1].quaternion = [0, 1, 0, 0]
  f.player.update(0.03)
  const opts = { clock: 0.03, step: 1 / 60, quality: 'adaptive', views: [f.view], budget: 1 }
  for (const order of [f.entries, f.entries.toReversed()]) {
    const stats = f.renderer.draw(order, opts)
    assert.equal(stats.particles.culled, 0)
    assert.equal(stats.particles.batches.find(b => b.drawn === 1).play, 'nearAnchor')
  }
})
