import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, compileSurfaces, createSurfaces, planExecution } from '../../src/index.ts'
import { hostPlans } from '../../src/execution/host.ts'
import { planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { partSurfaces } from '../../src/part-surfaces.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { effect, ink } from './fixture.ts'

const materials = new Map([['frost', ink().spec]])
const make = d => compileEffect(d, { materials, meshes: new Set() })
const options = {
  capabilities: { compute: true },
  maxPlays: 2,
  pool: { mode: 'required' },
  gpuSurfaces: { hero: 'skin', floor: 'plane' },
}
const at = pointer => error => error.pointer === pointer
const plan = compileSurfaces({ floor: { kind: 'host', dynamic: true } })
const movingSurface = { kind: 'plane', surface: 'floor', response: 'rest' }

test('continuous plans charge a bounded control row for each catch-up tick in each slot', () => {
  const source = effect(true)
  source.surfaces.floor = { kind: 'plane' }
  const fixed = planExecution(make(source), options).unit.pool
  source.surfaces.floor = { kind: 'host', dynamic: true }
  source.layers.unit.simulation.contact.continuous = true
  const program = make(source)
  for (const kind of ['plane', 'box', 'sphere']) {
    const settings = { ...options, gpuSurfaces: { ...options.gpuSurfaces, floor: kind } }
    const row = planExecution(program, settings).unit.pool
    assert.equal(row.path, 'pool')
    assert.deepEqual(row.movingSurface, { surface: 'floor', kind })
    assert.equal(row.storageBytes - fixed.storageBytes, 2 * 512 * 48)
    assert.equal(row.uploadBytes - fixed.uploadBytes, 2 * 512 * 48)
    const host = hostPlans(
      planPools([program], { ...settings, capabilities: checkedCapabilities(settings.capabilities) }),
    ).get(program)
    assert.equal(host.program.surfaces.definitions.floor.dynamic, true)
    assert(!host.program.surfaces.definitions.hero)
  }
  for (const floor of ['skin', 'sdf', undefined]) {
    const gpuSurfaces = floor ? { hero: 'skin', floor } : { hero: 'skin' }
    const slot = planExecution(program, { ...options, gpuSurfaces, pool: { mode: 'auto' } }).unit.pool
    assert.equal(slot.path, 'standard')
    assert.match(slot.reason, /continuous GPU contact/)
    assert.throws(
      () => planExecution(program, { ...options, gpuSurfaces }),
      at('/layers/unit/simulation/contact/surface'),
    )
  }
})

test('a connected event graph uses the launch-relative simulation clock on the standard path', () => {
  const source = effect(true)
  source.layers.unit.simulation.contact = {
    surface: 'floor',
    continuous: true,
    response: 'rest',
    signal: 'touch',
  }
  source.signals = { touch: { point: 'point3', normal: 'direction3' } }
  source.layers.spark = { type: 'emitter', settings: structuredClone(source.layers.unit.settings) }
  source.timeline.spark = { kind: 'burst', layer: 'spark', count: 1, on: 'touch' }
  const program = make(source)
  const result = planExecution(program, { ...options, pool: { mode: 'auto' } })
  assert.equal(result.unit.pool.path, 'standard')
  assert.equal(result.spark.pool.path, 'standard')
  assert.throws(() => planExecution(program, options), at('/layers/unit/simulation/contact/continuous'))
})

test('a part offsets sample times, and validation errors preserve pending births and the integration clock', () => {
  const commands = new PoolCommands(planPool({ capacity: 8, hz: 10, movingSurface, maxStepsPerUpdate: 4 }))
  const seen = []
  let failed = true
  const parent = createSurfaces(plan, {
    floor(time) {
      seen.push(time)
      if (time === 0.45 && failed) throw Error('provider busy')
      return { kind: 'plane', origin: [time, 2 * time, 0] }
    },
  })
  const surfaces = partSurfaces(plan, parent, 0.25)
  commands.emit({ position: [0, 1, 0], velocity: [0, 0, 0], lifetime: 2, count: 1 })
  assert.throws(() => commands.prepare(0.3, {}), at('/surfaces/floor'))
  assert.throws(() => commands.prepare(0.3, { surfaces }), at('/surfaces/floor'))
  assert.equal(commands.time, 0)
  assert.equal(commands.queued, 1)
  assert.deepEqual(seen, [0.25, 0.35, 0.45])
  failed = false
  const result = commands.prepare(0.3, { surfaces })
  assert.equal(result.steps, 3)
  const rows = new Float32Array(result.data.buffer, result.data.byteOffset, result.data.length).slice(-36)
  for (let i = 0; i < 3; i++) {
    assert.equal(rows[i * 12], Math.fround(0.25 + 0.1 * i))
    assert.equal(rows[i * 12 + 5], Math.fround(0.2))
    assert.equal(rows[i * 12 + 9], 1)
  }
  surfaces.dispose()
  assert.throws(() => surfaces.interval('floor', 0, 1), at('/surfaces'))
  parent.dispose()
})

test('native contact options reject mixed receivers, invalid shapes, speeds and unrepresentable geometry', () => {
  assert.throws(
    () => planPool({ capacity: 1, movingSurface, plane: { normal: [0, 1, 0], response: 'rest' } }),
    at('/pool/movingSurface'),
  )
  assert.throws(
    () => planPool({ capacity: 1, movingSurface: { ...movingSurface, kind: 'mesh' } }),
    at('/pool/movingSurface/kind'),
  )
  assert.throws(
    () => planPool({ capacity: 1, movingSurface: { ...movingSurface, maxSurfaceSpeed: 0 } }),
    at('/pool/movingSurface/maxSurfaceSpeed'),
  )
  const surfaces = createSurfaces(plan, {
    floor: () => ({ kind: 'sdf', shape: 'sphere', center: [1e9, 0, 0], radius: 1 }),
  })
  const commands = new PoolCommands(
    planPool({ capacity: 1, movingSurface: { ...movingSurface, kind: 'sphere' } }),
  )
  assert.throws(() => commands.prepare(0.1, { surfaces }), at('/surfaces/floor'))
  surfaces.dispose()
})
