import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planExecution } from '../../src/index.ts'
import { basic, measure, caps, compute, persistent, ground } from './probe.mjs'

for (const [label, outputs] of Object.entries({
  none: null,
  size: { size: 2 },
  offset: { offset: [0, 1, 0] },
  age: { gain: { particle: 'age' } },
})) {
  test('execution plan agrees with full-grant scheduling for emitter data ' + label, () => {
    const d = basic()
    if (outputs) d.data = { emitters: { unit: { outputs } } }
    measure(d, compute, {}, ({ player, p, draw }) => {
      const plan = planExecution(p, { mode: 'compute', capabilities: caps }).unit
      assert.equal(plan.stages.motion, outputs ? 'cpu' : 'compute')
      assert.equal(plan.motionByTrack.flight.path, plan.stages.motion)
      assert.equal(plan.stages.data, outputs ? 'cpu' : 'none')
      player.update(0.1)
      const s = draw()
      assert.equal(s.motionSamples, outputs ? 256 : 0)
      assert.equal(s.gpu.particles, outputs ? 0 : 256)
      if (outputs) assert.equal(s.gpu.fallbacks['Host particle data'], 256)
    })
  })
}

test('camera and quality transitions account for every persistent particle once', () => {
  measure(persistent(), compute, { origin: [0, 0, -10] }, ({ player, draw, view }) => {
    player.update(0.1)
    for (const quality of ['full', 'adaptive', 'full']) {
      const s = draw({ quality, views: [view] })
      assert.equal(s.visible, 256)
      assert.equal(s.motionSamples + s.gpu.persistent, 256)
      assert.equal(s.gpu.particles, s.gpu.persistent)
      if (quality === 'full') assert.equal(s.gpu.persistent, 256)
      const explained = Object.values(s.gpu.fallbacks).reduce((sum, count) => sum + count, 0)
      assert.equal(explained, s.motionSamples)
    }
  })
})

test('a definite terrain miss leaves the one mesh grant available for a visible orb', () => {
  const d = ground()
  d.layers.visible = {
    type: 'mesh',
    inputs: { position: [0, 0, -5], scale: 0.2 },
    settings: { shape: 'orb' },
  }
  d.timeline.visible = { kind: 'window', layer: 'visible' }
  measure(d, { maxMeshes: 1 }, {}, ({ player, draw, view }) => {
    player.update(0.1)
    const options = { quality: 'adaptive', views: [view] }
    const a = draw(options),
      b = draw({ ...options, visible: (_, layer) => layer !== 'lost' })
    assert.equal(a.quality.byKind.meshes.drawn, 1)
    assert.equal(a.windows.calls, 1)
    assert.ok(b.windows.triangles > 0)
    assert.equal(a.windows.triangles, b.windows.triangles)
  })
})
