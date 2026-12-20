import assert from 'node:assert/strict'
import test from 'node:test'
import { PerspectiveCamera } from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { band } from '../spline/program.ts'
import { strips } from './effect.ts'

function fixture(t, { count = 1, maxTrails = 8, authored = true } = {}) {
  const assets = createProgramResources([band])
  const { effect, lower } = strips(count)
  if (!authored) lower.visible = false
  const program = compileEffect(effect, assets.resources)
  const player = new VfxPlayer()
  const h = player.play(program)
  const fx = createRenderer(assets, [program], { maxTrails })
  t.after(() => {
    fx.dispose()
    player.dispose()
    assets.dispose()
  })
  const mesh = fx.trails.meshes.get('Band')
  function draw(dt, frame = {}) {
    player.update(dt)
    const plays = h.hasWork ? [{ id: 'a', program, frame: h.frame }] : []
    return fx.draw(plays, { clock: h.time, step: 1 / 120, ...frame })
  }
  function vertices() {
    const g = mesh.geometry
    const indices = g.index.array.subarray(0, g.drawRange.count)
    const { data } = g.getAttribute('position')
    return [Array.from(indices), Array.from(data.array.subarray(0, (Math.max(...indices) + 1) * data.stride))]
  }
  return { h, draw, vertices }
}
const hidden = { visible: () => false }
const only = name => ({ outputVisible: (_play, _layer, key) => key === name })

test('masked emitter continues both paths without drawing, uploading or consuming a quality grant', t => {
  const a = fixture(t),
    b = fixture(t)
  for (const dt of [0, 0.125, 0.125, 0, 0.125]) {
    const control = a.draw(dt)
    const masked = b.draw(dt, hidden)
    assert.equal(masked.quality.requested, 0)
    assert.equal(masked.particles.trailHeads, 0)
    assert.equal(masked.particles.motionSamples, 0)
    assert.equal(masked.particles.motionSkipped, 0)
    assert.equal(masked.trails.hiddenSamples, 2)
    assert.equal(masked.trails.uploadedBytes, 0)
    assert.equal(masked.trails.calls, 0)
    assert.equal(masked.trails.submitted, 0)
    assert.equal(masked.trails.points, 0)
    assert.equal(masked.trails.histories, 0)
    assert.equal(masked.trails.hiddenPoints, control.trails.points)
    assert.equal(masked.trails.hiddenHistories, 2)
  }
  const before = b.draw(0)
  assert.equal(before.trails.submitted, 2)
  assert.equal(before.trails.points, 8)
  assert.deepEqual(b.vertices(), a.vertices())
  assert.equal(b.draw(0, hidden).trails.calls, 0)
  assert.deepEqual(b.draw(0).trails, before.trails)
  assert.deepEqual(b.vertices(), a.vertices())
  b.h.stop('kill')
  const killed = b.draw(0, hidden).trails
  assert.equal(killed.histories + killed.hiddenHistories, 0)
})

test('independent output masks preserve shared strip order, death flags and retained tails', t => {
  const a = fixture(t),
    b = fixture(t)
  for (const dt of [0, 0.25, 0.25, 0.25]) {
    const ctrl = a.draw(dt),
      one = b.draw(dt, only('lower'))
    assert.equal(one.quality.requested, 1)
    assert.equal(one.quality.drawn, 1)
    assert.equal(one.particles.trailHeads, 1)
    assert.equal(one.trails.hiddenSamples, 1)
    assert.equal(one.trails.histories, 1)
    assert.equal(one.trails.hiddenHistories, 1)
    assert.equal(one.trails.hiddenPoints, one.trails.points)
    assert.equal(one.trails.points + one.trails.hiddenPoints, ctrl.trails.points)
    assert.equal(one.trails.submitted, Number(dt > 0))
  }
  assert.equal(b.draw(0).trails.submitted, 2)
  assert.deepEqual(b.vertices(), a.vertices())
  a.draw(0.375)
  const dead = b.draw(0.375, hidden)
  assert.equal(dead.trails.retained, 0)
  assert.equal(dead.trails.histories, 0)
  assert.equal(dead.trails.hiddenRetained, 1)
  assert.equal(dead.trails.hiddenHistories, 1)
  assert.equal(dead.trails.hiddenSamples, 0)
  assert.equal(dead.trails.uploadedBytes, 0)
  assert.equal(b.draw(0).trails.submitted, 1)
  assert.deepEqual(b.vertices(), a.vertices())
  const expired = b.draw(0.75, hidden).trails
  assert.equal(expired.histories + expired.hiddenHistories, 0)
})

test('masked histories yield capacity to visible heads and never bypass an authored disable', t => {
  const f = fixture(t, { count: 5, maxTrails: 2 })
  const pre = f.draw(0, hidden)
  assert.equal(pre.trails.histories, 0)
  assert.equal(pre.trails.hiddenHistories, 2)
  assert.equal(pre.trails.hiddenSamples, 2)
  const visible = f.draw(0.25, only('lower'))
  assert.equal(visible.trails.histories, 2)
  assert.equal(visible.trails.hiddenHistories, 0)
  assert.equal(visible.trails.hiddenSamples, 0)
  assert.equal(visible.trails.clipped, 3)
  const next = f.draw(0.25, only('lower'))
  assert.equal(next.trails.submitted, 2)
  assert.equal(next.trails.points, 4)
  const disabled = fixture(t, { authored: false })
  assert.equal(disabled.draw(0, hidden).trails.hiddenSamples, 1)
  assert.equal(disabled.draw(0.1).trails.histories, 1)
  const empty = fixture(t, { maxTrails: 0 })
  assert.equal(empty.draw(0, hidden).trails.hiddenSamples, 0)
  assert.equal(empty.draw(0.1).trails.histories, 0)
})

test('culling and zero particle quality grants do not admit masked history work', t => {
  const f = fixture(t)
  const away = new PerspectiveCamera(40, 1, 0.1, 1000)
  away.position.z = -100
  const culled = f.draw(0.125, { quality: 'adaptive', views: [away] })
  assert.equal(culled.quality.culled, 1)
  assert.equal(culled.trails.hiddenSamples, 0)
  assert.equal(culled.trails.histories, 0)
  const blocked = f.draw(0.25, { budgets: { particles: 0 } })
  assert.equal(blocked.quality.budgeted, 1)
  assert.equal(blocked.trails.hiddenSamples, 0)
  assert.equal(blocked.trails.histories, 0)
  assert.equal(f.draw(0.125).trails.submitted, 0)
})
