import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { poolTrailCost, trailPoints } from '../../src/execution/trails.ts'
import { band } from '../spline/program.ts'
import { strips } from './effect.ts'

const assets = { materials: new Map([['Band', band.spec]]), meshes: new Set() }
const required = { pool: { mode: 'required' }, maxPlays: 2, capabilities: { compute: true } }
const plan = (d, options = {}) => planExecution(compileEffect(d, assets), { ...required, ...options }).unit
const at = pointer => e => e instanceof EffectError && e.pointer === pointer

test('both named strips reserve independent device history, bounded geometry and exact work', () => {
  const { effect } = strips(129)
  const { pool, path, outputs, cost, hostAccesses } = plan(effect, { maxTrails: 65, views: 2 })
  assert.equal(path, 'compute')
  assert.deepEqual(hostAccesses, [])
  assert.equal(pool.path, 'pool')
  const strip = poolTrailCost(129, 65)
  assert.equal(strip.trails, 65)
  assert.equal(strip.workgroups, 6)
  assert.equal(strip.uploadedBytes, 132)
  assert.equal(strip.dispatches, 4)
  assert.equal(
    strip.deviceBytes,
    strip.buffers.reduce((a, b) => a + b),
  )
  assert.equal(pool.outputWorkgroups, 12)
  for (const name of ['main', 'lower']) {
    const o = pool.outputs[name]
    assert.equal(o.shape, 'trail')
    assert.equal(o.indexed, true)
    assert.equal(o.trails, 65)
    assert.equal(o.deviceBytes, strip.deviceBytes)
    assert.equal(outputs[name].cost.storageBytes, strip.deviceBytes * 2)
    assert.equal(outputs[name].cost.vertexEvaluations, 2 * trailPoints * 65 * 2 * 2)
    assert.equal(outputs[name].cost.sharedInstanceBytes, 0)
  }
  assert.equal(cost.storageBytes, pool.storageBytes)
  const small = plan(effect, { maxTrails: 1 })
  const delta = 4 * (strip.deviceBytes - poolTrailCost(129, 1).deviceBytes)
  assert.equal(cost.storageBytes - small.cost.storageBytes, delta)
  assert.equal(plan(effect, { maxTrails: 512 }).pool.outputs.main.trails, 129)
})

test('storage, binding and zero-history limits identify the affected strip before allocation', () => {
  const { effect } = strips(30)
  const pointer = '/layers/unit/settings/output/shape'
  for (const options of [
    { maxTrails: 0 },
    { capabilities: { compute: true, maxStorageBuffersPerShaderStage: 5 } },
    { capabilities: { compute: true, maxStorageBufferBindingSize: 65536 } },
  ]) {
    assert.throws(() => plan(effect, options), at(pointer))
    const auto = plan(effect, { ...options, pool: { mode: 'auto' } })
    assert.equal(auto.pool.path, 'standard')
    assert.equal(auto.pool.pointer, pointer)
  }
  for (const maxTrails of [-1, 1.25, Infinity, 10923])
    assert.throws(() => plan(effect, { maxTrails }), at('/maxTrails'))
  const exact = plan(effect).pool.storageBytes
  assert.equal(plan(effect, { pool: { mode: 'required', maxBytes: exact } }).pool.path, 'pool')
  assert.throws(() => plan(effect, { pool: { mode: 'required', maxBytes: exact - 1 } }), at('/pool/maxBytes'))
})

test('strip identity never depends on a camera sort or sprite atlas', () => {
  for (const [key, value] of [
    ['sort', { by: 'depth' }],
    ['atlas', { columns: 2, rows: 2, frame: 0 }],
  ]) {
    const { effect, lower } = strips()
    lower[key] = value
    assert.throws(() => plan(effect), at('/layers/unit/settings/outputs/lower/' + key))
  }
})

test('velocity reserves the previous clip and point validity varying separately', () => {
  const { effect } = strips()
  const limits = n => ({ capabilities: { compute: true, maxInterStageShaderVariables: n } })
  assert.equal(plan(effect, limits(8)).pool.path, 'pool')
  assert.throws(
    () => plan(effect, { ...limits(9), particleMotion: true }),
    at('/layers/unit/settings/output/material'),
  )
  assert.equal(plan(effect, { ...limits(10), particleMotion: true }).pool.path, 'pool')
})
