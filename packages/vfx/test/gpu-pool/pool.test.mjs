import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkLimits, planPool } from '../../src/webgpu/pool/plan.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { Reference } from './cpu-model.ts'
import { settings, burst, bindings } from './fixture.ts'

test('validate pool dimensions, behaviors, fields, typed expressions and storage limits before allocating', () => {
  const plan = planPool(settings())
  assert.equal(plan.layout.stride, 352)
  assert.equal(plan.layout.attributes.trailenergy.type, 'float')
  assert.equal(plan.layout.inputs.sequence.type, 'uint')
  for (const edit of [
    { capacity: 0 },
    { hz: 120.1 },
    { maxStepsPerUpdate: -1 },
    { eventCapacity: 1e9 },
    { commandCapacity: 0 },
    { plane: { normal: [0, 0, 0], response: 'slide' } },
    { behaviors: [{ kind: 'drag', rate: -1 }] },
    { behaviors: [{ kind: 'field', field: 'heat' }] },
    { fields: [settings().fields[0], settings().fields[0]] },
    { maxFields: 1 },
    { events: ['death', 'death'] },
    { attributes: { x: { type: 'float', init: { attribute: 'x' } } } },
    { materialInputs: { bad: { type: 'float', read: { particle: 'normal' } } } },
    { materialInputs: { bad: { type: 'float', read: { field: 'heat', at: 5 } } } },
    { materialInputs: { bad: { type: 'float', read: { field: 'heat', at: { field: 'heat' } } } } },
    { attributes: { bad: { type: 'vec3', init: { field: 'wind', at: { attribute: 'bad' } } } } },
    { outputs: { tint: { table: 'missing', column: 'hue' } } },
  ])
    assert.throws(() => planPool({ ...settings(), ...edit }), TypeError)
  const limits = {
    maxStorageBuffersPerShaderStage: 8,
    maxBindingsPerBindGroup: 16,
    maxComputeWorkgroupSizeX: 256,
    maxComputeInvocationsPerWorkgroup: 256,
    maxComputeWorkgroupStorageSize: 16384,
    maxComputeWorkgroupsPerDimension: 65535,
    maxStorageBufferBindingSize: 2 ** 27,
    maxBufferSize: 2 ** 28,
  }
  checkLimits(plan, limits)
  for (const edit of [
    { maxStorageBuffersPerShaderStage: 5 },
    { maxComputeWorkgroupStorageSize: 511 },
    { maxComputeWorkgroupsPerDimension: 4 },
    { maxBufferSize: 4096 },
    { maxStorageBufferBindingSize: 8192 },
  ])
    assert.throws(() => checkLimits(plan, { ...limits, ...edit }))
})

test('batch range cancellation preserves original ordinals and upload cost is independent of particle count', () => {
  const q = new PoolCommands(planPool({ capacity: 1024, commandCapacity: 3 }))
  const small = q.emit(burst(1))
  const a = q.prepare(0, {})
  const bytes = a.data.byteLength
  a.commit()
  const big = q.emit(burst(100000))
  assert.equal(q.prepare(0, {}).data.byteLength, bytes)
  q.kill(big, 4)
  q.kill(small)
  assert.throws(() => q.kill(big, 6), /capacity/)
  const b = q.prepare(0, {})
  assert.deepEqual([...b.data.slice(0, 5)], [0, 0, 99999, 2, 1])
  assert.deepEqual([...b.data.slice(16, 20)], [4, big, 0, 42])
  assert.deepEqual([...b.data.slice(36, 40)], [99999, big, 5, 42])
  b.commit()
  assert.equal(q.prepare(0, {}).active, false)
  q.reset()
  assert.equal(q.emit(burst(2)), big + 1)
  for (const x of [
    { seed: -1 },
    { count: 0 },
    { lifetime: [0.1, 0.01] },
    { position: [NaN, 0, 0] },
    { size: -0.1 },
  ]) {
    assert.throws(() => q.emit({ ...burst(1), ...x }))
  }
})

test('integer simulation ticks survive jitter, pauses and rejected submissions without losing queued births', () => {
  const jitter = Array(5).fill([0.012, 0.018, 0.005, 0.027, 0.038]).flat()
  for (const sequence of [...[30, 60, 144].map(hz => Array(hz / 2).fill(1 / hz)), jitter]) {
    const commands = new PoolCommands(planPool(settings()))
    commands.emit(burst(12))
    for (const dt of [-1, NaN, 5]) assert.throws(() => commands.prepare(dt, { bindings }))
    assert.throws(() => commands.prepare(0.1, {}), /core/)
    assert.equal(commands.time, 0)
    let count = 0
    for (const [i, dt] of sequence.entries()) {
      const job = commands.prepare(dt, { bindings })
      count += job.steps
      if (!i) assert.equal(job.data[2], 12)
      job.commit()
    }
    assert.equal(commands.time, 0.5)
    assert.equal(count, 60)
    assert.equal(commands.prepare(0, {}).steps, 0)
  }
})

test('synchronous updates use old attribute values and named material inputs read the committed row', () => {
  const ref = new Reference(settings())
  ref.emit(1, burst(520))
  const x = ref.rows[0].position,
    view = ref.fields.at(0),
    wind = view.sample('wind', x)
  const remote = view.sample(
    'heat',
    x.map((a, i) => a + wind[i]),
  )
  assert.notEqual(remote, view.sample('heat', x))
  assert.equal(ref.rows[0].values.probe, remote)
  assert.equal(ref.bytes()[ref.plan.layout.inputs.movedHeat.offset / 4], Math.fround(remote))
  ref.advance(1, bindings)
  const { values } = ref.rows[0]
  assert.equal(values.last, 0.1)
  assert.ok(values.trailenergy > 0.1)
  assert.equal(values.pair, 1)
  const after = ref.bytes(),
    input = ref.plan.layout.inputs
  assert.deepEqual([...after.slice(input.safe.offset / 4, input.safe.offset / 4 + 3)], [0, 1, 0])
  assert.equal(new Uint32Array(after.buffer)[input.sequence.offset / 4], 1)
  ref.advance(41, bindings)
  assert.equal(ref.rows.length, 394)
})
