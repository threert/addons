import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { poolReads } from '../../src/execution/outputs.ts'
import { poolOrderCost } from '../../src/sorting/pool.ts'
import { spec } from '../spec.ts'
import { multiFlock, wing, ray } from './effect.ts'

const flock = JSON.parse(
  readFileSync(new URL('../fixtures/samples/flock/Flock.vfx.json', import.meta.url), 'utf8'),
)
const source = () => multiFlock(flock)
const compile = (doc = source()) =>
  compileEffect(doc, {
    materials: new Map([
      ['FlockInk', spec('FlockInk')],
      [wing.id, wing],
      [ray.id, ray],
    ]),
    meshes: new Set(['Wing']),
  })
const options = {
  pool: { mode: 'auto' },
  capabilities: { compute: true },
  maxPlays: 2,
  vertices: { 'birds/wings': 24 },
}
const plan = (p = compile(), overrides = {}) => planExecution(p, { ...options, ...overrides }).birds
const at = pointer => error => error instanceof EffectError && error.pointer === pointer

test('a single staged simulation owns the draw costs and data of every resident view', () => {
  const multi = plan(),
    { pool } = multi
  const single = plan(compile(flock)).pool
  assert.equal(pool.path, 'pool')
  assert.equal(pool.capacity, 4096)
  assert.equal(multi.cost.capacity, 8192)
  assert.equal(pool.stageWorkgroups, single.stageWorkgroups)
  assert.equal(pool.recordBytes, 160 + 64 + 32 + 32) // pose, two scalar attributes, two distinct reads
  assert.equal(multi.outputs.wings.cost.vertices, 24)
  assert.equal(multi.outputs.rays.cost.vertices, 6)
  assert.equal(multi.outputs.wings.stages.bindings, 'vertex')
  assert.equal(multi.outputs.wings.cost.bindingComponents, 2)
  assert.equal(multi.cost.sharedInstanceBytes, 0)
  assert.deepEqual(Object.keys(multi.outputs), ['main', 'wings', 'rays', 'disabled'])
  assert.deepEqual(Object.keys(pool.outputs), Object.keys(multi.outputs))
  assert.ok(Object.isFrozen(pool.outputs))
  let cost = 0,
    groups = 0
  const profile = source().layers.birds.settings
  for (const [name, view] of Object.entries(pool.outputs)) {
    const { shape, sort } = name === 'main' ? profile.output : profile.outputs[name]
    const order = poolOrderCost(pool.capacity, { indexed: shape.kind === 'mesh', sort })
    assert.equal(view.deviceBytes, order.deviceBytes)
    assert.equal(multi.outputs[name].stages.sort, sort ? 'compute' : undefined)
    assert.equal(multi.outputs[name].cost.storageBytes, 2 * order.deviceBytes)
    assert.equal(view.workgroups, order.workgroups)
    assert.ok(Object.isFrozen(view))
    groups += order.workgroups
    cost += order.deviceBytes
  }
  assert.equal(pool.outputWorkgroups, groups)
  const rows = pool.capacity * (pool.recordBytes - single.recordBytes)
  const delta = pool.slots * (2 * rows + cost - single.outputs.main.deviceBytes)
  assert.equal(pool.storageBytes, single.storageBytes + delta)
  assert.equal(multi.cost.storageBytes, pool.storageBytes)
  assert.equal(plan(compile(), { pool: { mode: 'required', maxBytes: pool.storageBytes } }).pool.path, 'pool')
  assert.throws(
    () => plan(compile(), { pool: { mode: 'auto', maxBytes: pool.storageBytes - 1 } }),
    at('/layers/birds/simulation/stages'),
  )
})

test('view-local names cannot shadow another read; live-only material vectors occupy no particle storage', () => {
  const lanes = { type: 'vec4', components: [{ param: 'strength' }, 0.5, { particle: 'age' }, 0] }
  const age = { type: 'float', source: { particle: 'age' } }
  const { inputs, aliases } = poolReads({
    secondary: {
      sample: age,
      input1: lanes,
      other: { type: 'vec4', components: [1, { param: 'size' }, 0, 0] },
    },
    main: { sample: lanes, input1: { type: 'float', source: { attribute: 'amount' } } },
    third: { sample: { ...lanes, components: [{ param: 'tint' }, 0.5, { particle: 'age' }, 0] }, more: age },
  })
  assert.equal(Object.keys(inputs).length, 3)
  assert.equal(aliases.main.sample, 'sample')
  assert.deepEqual(inputs.sample.components, [0, 0.5, { particle: 'age' }, 0])
  assert.equal(aliases.secondary.input1, 'sample')
  assert.equal(aliases.secondary.other, undefined)
  assert.equal(aliases.third.sample, 'sample')
  assert.equal(aliases.third.more, aliases.secondary.sample)
  assert.equal(aliases.third.more, 'input2')
})

test('a resident mesh uses the device stream limits without redundant instance attributes', () => {
  const program = compile()
  const capabilities = {
    compute: true,
    maxVertexAttributes: 11,
    maxVertexBuffers: 4,
    maxVertexBufferArrayStride: 32,
    maxInterStageShaderVariables: 7,
  }
  assert.equal(plan(program, { capabilities }).pool.path, 'pool')
  const atStage = at('/layers/birds/simulation/stages')
  for (const key of [
    'maxVertexAttributes',
    'maxVertexBuffers',
    'maxVertexBufferArrayStride',
    'maxInterStageShaderVariables',
  ])
    assert.throws(
      () => plan(program, { capabilities: { ...capabilities, [key]: capabilities[key] - 1 } }),
      atStage,
    )
  assert.throws(() => plan(program, { capabilities, particleMotion: true }), atStage)
  const withHistory = { ...capabilities, maxInterStageShaderVariables: 8 }
  assert.equal(plan(program, { capabilities: withHistory, particleMotion: true }).pool.path, 'pool')
  assert.throws(() => plan(program, { particleMotion: 1 }), at('/particleMotion'))
})

test('equivalent nested channel expressions share the material row and the device read slot', () => {
  const baseline = plan().pool
  const doc = source(),
    { wings, rays } = doc.layers.birds.settings.outputs
  const messages = { fields: { energy: 'float' }, capacity: 64, lifetime: 0.25, overflow: 'drop-newest' }
  doc.data.channels = { messages }
  wings.bindings.power = { add: [0.5, { channel: 'messages', column: 'energy', fallback: 0 }] }
  rays.bindings.gain = { add: [0.5, { fallback: 0, column: 'energy', channel: 'messages' }] }
  const p = compile(doc)
  const current = plan(p, { gpuChannels: { messages } }).pool
  assert.deepEqual(current.channels, ['messages'])
  assert.equal(current.recordBytes, baseline.recordBytes)
  assert.equal(current.storageBytes, baseline.storageBytes + 16 * current.slots)
  assert.equal(current.uploadBytes, baseline.uploadBytes)
  assert.equal(current.channelWorkgroups, 1)
})

test('limits on an additional order reject before allocation and cannot hide a staged host fallback', () => {
  const doc = source()
  delete doc.layers.birds.settings.output.sort
  const staged = compile(doc)
  delete doc.layers.birds.simulation.stages
  const plain = compile(doc)
  for (const reduced of [
    { maxDynamicUniformBuffersPerPipelineLayout: 0 },
    { maxComputeWorkgroupStorageSize: 600 },
    { maxUniformBufferBindingSize: 32 },
    { maxBindingsPerBindGroup: 6 },
    { maxComputeWorkgroupsPerDimension: 40 },
  ]) {
    const capabilities = { compute: true, maxVertexAttributes: 24, ...reduced }
    assert.throws(() => plan(staged, { capabilities }), at('/layers/birds/simulation/stages'))
    const atSort = '/layers/birds/settings/outputs/wings/sort'
    assert.throws(() => plan(plain, { capabilities, pool: { mode: 'required' } }), at(atSort))
    const fallback = plan(plain, { capabilities })
    assert.equal(fallback.pool.path, 'standard')
    assert.equal(fallback.pool.pointer, atSort)
  }
})
