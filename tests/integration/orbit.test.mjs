import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, VfxPlayer } from '@threert/vfx'
import { createAnchorRuntime, createGeometryCache } from '@threert/vfx/webgpu/runtime'
import { createProgramResources } from '@threert/vfx/webgpu'
import { InstancedMesh } from 'three/webgpu'
import { orbit } from '../../examples/orbit/orbit.ts'

test('Orbit shares the shared geometry and a translated vane drives the local burst', t => {
  const { definition, programs, anchors } = orbit.simulation
  const assets = createProgramResources(programs)
  const cache = createGeometryCache()
  const bindings = createAnchorRuntime()
  const player = new VfxPlayer()
  t.after(() => {
    player.dispose()
    bindings.dispose()
    cache.dispose()
    assets.dispose()
  })
  const { layer } = orbit.order.find(plan => plan.id === 'vanes')
  const grid = cache.resolve(layer.geometry)
  const other = cache.resolve(layer.geometry)
  assert.equal(grid.geometry, other.geometry)
  other.dispose()
  assert.equal(cache.size, 1)

  const program = layer.material.createMeshMaterial()
  const mesh = new InstancedMesh(grid.geometry, program.material, layer.count)
  mesh.position.x = 0.25
  const motion = layer.motion.bind(mesh, { params: orbit.params })
  t.after(() => {
    motion.dispose()
    mesh.dispose()
    program.dispose()
    grid.dispose()
    assert.equal(cache.size, 0)
  })

  bindings.register('vanes', mesh)
  const play = player.play(compileEffect(definition, assets.resources), {
    bindings: { tip: () => bindings.sample(anchors.tip).position },
  })
  const cue = orbit.timeline[0]
  play.sendEvent(cue.signal, { id: 'first', time: cue.at })
  function tick(seconds) {
    motion.update(seconds)
    bindings.begin(motion.time)
    player.update(seconds)
    return play.frame.bursts
  }
  assert.equal(tick(0.25).length, 0)
  const [north] = tick(0.25)
  assert.equal(north.count, 13)
  assert.ok(Math.abs(north.position[0] - 0.25) < 1e-6)
  assert.ok(Math.abs(north.position[1] - 0.78) < 1e-6)
  const [west] = tick(0.25)
  assert.equal(west.id, north.id)
  assert.ok(west.position[0] < -0.29)
  assert.equal(tick(0.25).length, 0)
})
