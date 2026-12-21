import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { hostPlans } from '../../src/execution/host.ts'
import { planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { createGpuSkinSurface, createGpuSdfSurface, createParticlePool } from '@threert/vfx/webgpu/runtime'
import { skinInput } from '../../src/webgpu/sampling/geometry.ts'
import { effect, ink, rig, floor } from './fixture.ts'
import { createSurfaces, compileSurfaces } from '../../src/index.ts'
import { partSurfaces } from '../../src/part-surfaces.ts'
import { playPlanes } from '../../src/surfaces/static.ts'
import { resources } from '../fixtures/samples/resources.mjs'
import { forgeCombo } from '../fixtures/samples/forge/forge.ts'

const materials = new Map([['frost', ink().spec]])
const make = (d = effect()) => compileEffect(d, { materials, meshes: new Set() })
const options = {
  capabilities: { compute: true },
  maxPlays: 2,
  pool: { mode: 'required' },
  gpuSurfaces: { hero: 'skin' },
}
const at = pointer => e => e instanceof EffectError && e.pointer === pointer

test('host plane costs one vec4 per slot and keeps the original snapshotted provider', () => {
  const source = effect()
  source.surfaces.floor = { kind: 'plane' }
  const authored = planExecution(make(source), options).unit.pool
  source.surfaces.floor = { kind: 'host' }
  const p = make(source),
    opts = { ...options, gpuSurfaces: { hero: 'skin', floor: 'plane' } }
  assert.throws(() => planExecution(p, options), at('/layers/unit/simulation/contact/surface'))
  const plan = planExecution(p, opts).unit.pool
  assert.equal(plan.hostPlane, 'floor')
  assert.equal(plan.storageBytes, authored.storageBytes + 2 * 16)
  assert.equal(plan.uploadBytes, authored.uploadBytes + 2 * 16)
  const host = hostPlans(
    planPools([p], { ...opts, capabilities: checkedCapabilities(opts.capabilities) }),
  ).get(p)
  assert.equal(host.program.surfaces.definitions.floor.kind, 'host')
  assert.deepEqual([...host.planes], ['floor'])
  const plane = { kind: 'plane', origin: [1, -3, 1], normal: [0, 2, 0] }
  let calls = 0
  const runtime = createSurfaces(host.program.surfaces, {
    floor() {
      calls++
      return plane
    },
  })
  const child = partSurfaces(compileSurfaces({ floor: { kind: 'host' } }), runtime, 0.25)
  plane.origin[1] = 4
  assert.deepEqual(playPlanes(runtime, host.planes).floor, [0, 1, 0, -3])
  assert.deepEqual(playPlanes(child, host.planes).floor, [0, 1, 0, -3])
  assert.equal(calls, 1)
  child.dispose()
  runtime.dispose()
  const field = createSurfaces(host.program.surfaces, { floor })
  assert.throws(() => playPlanes(field, host.planes), at('/surfaces/floor/kind'))
  field.dispose()
  source.surfaces.floor.dynamic = true
  assert.throws(() => planExecution(make(source), opts), at('/layers/unit/simulation/contact/surface'))
})

test('a declared static host plane closes the full original ForgeCombo contact graph', () => {
  const p = compileEffect(forgeCombo, resources)
  const plans = planExecution(p, {
    ...options,
    maxPlays: 1,
    maxParticles: 4096,
    maxTrails: 128,
    pool: { mode: 'required', eventCapacity: 128 },
    gpuSurfaces: { floor: 'plane' },
  })
  const rows = Object.values(plans).map(p => p.pool)
  assert.equal(rows.length, 33)
  assert.ok(rows.every(plan => plan.path === 'pool'))
  assert.equal(rows.filter(plan => plan.hostPlane === 'floor').length, 11)
  assert.equal(plans.Ember.pool.routes, 11)
  assert.equal(plans.Spatter.pool.routes, 11)
})

test('the planner charges one static volume across concurrent slots and independent emitters', () => {
  const source = effect()
  source.layers.echo = structuredClone(source.layers.unit)
  source.timeline.echo = { kind: 'burst', layer: 'echo', count: 256 }
  const p = make(source)
  const { unit, echo } = planExecution(p, options)
  const bytes = floor().distances.length * 4
  assert.equal(unit.pool.surfaceBytes, bytes)
  assert.equal(echo.pool.surfaceBytes, 0)
  assert.equal(unit.pool.storageBytes, echo.pool.storageBytes + bytes)
  assert.equal(unit.pool.skin, 'hero')
  assert.equal(unit.pool.sdf, 'floor')
  assert.equal(unit.pool.depth, undefined)
  assert.equal(unit.pool.slots, 2)
  assert.equal(unit.pool.path, 'pool')
  assert.equal(unit.cost.storageBytes, unit.pool.storageBytes)
  const maxBytes = unit.pool.storageBytes + echo.pool.storageBytes
  assert.equal(planExecution(p, { ...options, pool: { ...options.pool, maxBytes } }).echo.pool.path, 'pool')
  assert.throws(
    () => planExecution(p, { ...options, pool: { ...options.pool, maxBytes: maxBytes - 1 } }),
    at('/pool/maxBytes'),
  )
  const host = hostPlans(
    planPools([p], { ...options, capabilities: checkedCapabilities(options.capabilities) }),
  ).get(p)
  assert.ok(!host.program.surfaces.definitions.hero)
  assert.ok(!host.program.simulation)
})

test('dynamic surfaces require a provider and distinguish signed distance from depth', () => {
  const p = make(effect(true))
  const required = gpuSurfaces => planExecution(p, { ...options, gpuSurfaces })
  const auto = planExecution(p, { ...options, pool: { mode: 'auto' } })
  assert.equal(auto.unit.pool.path, 'standard')
  assert.equal(auto.unit.pool.pointer, '/layers/unit/simulation/contact/surface')
  assert.throws(() => required({ floor: 'sdf' }), at('/layers/unit/simulation/spawn'))
  assert.throws(
    () => required({ floor: 'skin', hero: 'skin' }),
    at('/layers/unit/simulation/contact/surface'),
  )
  assert.throws(() => required({ hero: 'cylinder' }), at('/gpuSurfaces/hero'))
  assert.throws(() => required({ 'bad key': 'skin' }), at('/gpuSurfaces/bad key'))
  assert.throws(() => planExecution(p, { gpuSurfaces: { hero: 'skin' } }), at('/gpuSurfaces'))
  const gpuSurfaces = { hero: 'skin', floor: 'sdf' }
  const linked = required(gpuSurfaces).unit.pool
  assert.equal(linked.surfaceBytes, undefined)
  assert.equal(linked.sdf, 'floor')
  assert.equal(linked.depth, undefined)
  assert.throws(
    () => planExecution(p, { ...options, gpuSurfaces, depthSurfaces: ['floor'] }),
    at('/gpuSurfaces/floor'),
  )
  const other = planExecution(p, { ...options, depthSurfaces: ['floor'] }).unit.pool
  assert.equal(other.depth, 'floor')
  assert.equal(other.sdf, undefined)
  assert.equal(other.skin, 'hero')
})

test('device limits, float precision and incompatible host resources fail at the controlling property', () => {
  const p = make()
  for (const [key, value, pointer] of [
    ['maxTextureDimension3D', 2, '/surfaces/floor/dimensions'],
    ['maxSampledTexturesPerShaderStage', 1, '/pool/device'],
    ['maxBindingsPerBindGroup', 7, '/pool/device'],
  ])
    assert.throws(
      () => planExecution(p, { ...options, capabilities: { compute: true, [key]: value } }),
      at(pointer),
    )
  const source = effect()
  source.surfaces.floor.origin = [1e10, -1, -1]
  assert.throws(() => planExecution(make(source), options), at('/surfaces/floor/spacing'))
  source.surfaces.hero.dynamic = false
  assert.throws(() => planExecution(make(source), options), at('/layers/unit/simulation/spawn'))
})

test('bad geometry, samples, and host limits are rejected before allocation', async t => {
  const actor = rig(),
    source = { mesh: actor.mesh }
  t.after(() => actor.dispose())
  const captured = skinInput(source, 4096)
  assert.equal(captured.triangles, 3)
  assert.equal(captured.leaves, 4)
  assert.equal(captured.indices[0], 0)
  assert.equal(captured.data[0], -2)
  actor.geometry.attributes.position.setX(0, 9)
  assert.equal(captured.data[0], -2)
  await assert.rejects(createGpuSkinSurface(null, source, { maxBytes: 64 }), at('/skin/maxBytes'))
  actor.geometry.attributes.skinIndex.setX(0, 3)
  await assert.rejects(createGpuSkinSurface(null, source), at('/skin/mesh/attributes/skinIndex/0/0'))
  actor.geometry.attributes.skinIndex.setX(0, 0)
  actor.geometry.attributes.skinWeight.setX(2, -0.125)
  await assert.rejects(createGpuSkinSurface(null, source), at('/skin/mesh/attributes/skinWeight/2/0'))
  actor.geometry.attributes.skinWeight.setX(2, 1)
  const inverse = actor.mesh.skeleton.boneInverses.pop()
  await assert.rejects(createGpuSkinSurface(null, source), at('/skin/mesh/skeleton'))
  actor.mesh.skeleton.boneInverses.push(inverse)
  actor.geometry.setDrawRange(3, 8)
  await assert.rejects(createGpuSkinSurface(null, source), at('/skin/mesh/drawRange'))
  const grid = floor()
  await assert.rejects(createGpuSdfSurface(null, grid, { maxBytes: 71 }), at('/sdf/maxBytes'))
  await assert.rejects(createGpuSdfSurface(null, { ...grid, spacing: [2, 0, 1] }), at('/sdf/spacing'))
  await assert.rejects(createGpuSdfSurface(null, { ...grid, dimensions: [2, 1, 1] }), at('/sdf/dimensions/1'))
  await assert.rejects(createGpuSdfSurface(null, { ...grid, distances: [1] }), at('/sdf/distances'))
  grid.distances[10] = NaN
  await assert.rejects(createGpuSdfSurface(null, grid), at('/sdf/distances/10'))
  await assert.rejects(
    createParticlePool(null, { capacity: 1, sdf: { surface: {}, response: 'kill' } }),
    at('/pool/sdf/surface'),
  )
  await assert.rejects(
    createParticlePool(null, {
      capacity: 1 << 20,
      maxStepsPerUpdate: 1024,
      sdf: { surface: {}, response: 'bounce' },
    }),
    at('/pool/maxStepsPerUpdate'),
  )
  await assert.rejects(
    createParticlePool(null, { capacity: 1, spawn: { surface: {} } }),
    at('/pool/spawn/surface'),
  )
})
