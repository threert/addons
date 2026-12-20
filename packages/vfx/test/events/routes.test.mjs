import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError } from '../../src/index.ts'
import { eventRoutes, createGpuEventGraph } from '../../src/webgpu/events/index.ts'
import { checkGraphLimits, planGraph } from '../../src/webgpu/events/plan.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { checkLimits, planPool } from '../../src/webgpu/pool/plan.ts'
import { emit, resources, scene } from '../simulation/fixture.mjs'

const bad = pointer => error => error instanceof EffectError && error.pointer === pointer
const template = { count: 2, position: [1, 2, 3], velocity: [0, 0, 0], lifetime: 1 }
const edge = { source: 'a', target: 'b', kind: 'birth', burst: template }
const producer = planPool({ capacity: 4, events: ['birth', 'death'], eventCapacity: 3 })
const plans = new Map([
  ['c', producer],
  ['b', producer],
  ['a', producer],
])
const capabilities = {
  maxStorageBuffersPerShaderStage: 8,
  maxBindingsPerBindGroup: 6,
  maxBindGroups: 2,
  maxUniformBuffersPerShaderStage: 1,
  maxUniformBufferBindingSize: 16,
  minUniformBufferOffsetAlignment: 256,
  maxStorageBufferBindingSize: 128 * 1024 * 1024,
  maxBufferSize: 256 * 1024 * 1024,
  maxComputeWorkgroupsPerDimension: 65535,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupStorageSize: 16384,
  maxSampledTexturesPerShaderStage: 1,
}

function authored(track = {}) {
  return compileEffect(
    {
      ...scene,
      id: 'Chain',
      layers: {
        rocket: emit({
          onBirth: 'born',
          contact: { surface: 'floor', response: 'bounce', signal: 'land' },
          onDeath: 'expired',
        }),
        impact: { ...emit(), inputs: { position: { event: 'point' }, direction: { event: 'normal' } } },
        fixed: { ...emit(), inputs: { position: [1, 2, 3] } },
      },
      timeline: {
        launch: { kind: 'burst', layer: 'rocket', count: 1 },
        onLaunch: { kind: 'burst', layer: 'fixed', count: 3, on: 'born' },
        onImpact: { kind: 'burst', layer: 'impact', count: 5, on: 'land', ...track },
        onExpire: { kind: 'burst', layer: 'impact', count: 2, on: 'expired' },
      },
    },
    resources,
  )
}

test('the compiled timeline supplies signal names, targets, offsets and fanout', () => {
  const calls = []
  const routes = eventRoutes(authored(), (track, kind, source, signal) => {
    calls.push([track.key, kind, source, signal])
    return template
  })
  assert.deepEqual(calls, [])
  assert.deepEqual(
    routes.map(r => [r.source, r.target, r.kind, r.inheritPosition, r.burst().count]),
    [
      ['rocket', 'fixed', 'birth', false, 3],
      ['rocket', 'impact', 'contact', true, 5],
      ['rocket', 'impact', 'death', true, 2],
    ],
  )
  assert.deepEqual(calls, [
    ['onLaunch', 'birth', 'rocket', 'born'],
    ['onImpact', 'contact', 'rocket', 'land'],
    ['onExpire', 'death', 'rocket', 'expired'],
  ])
  assert(Object.isFrozen(routes) && routes.every(Object.isFrozen))
  for (const timing of [{ start: 0.5 }, { every: 0.5, duration: 1 }]) {
    const scheduled = eventRoutes(authored(timing), () => template)
    assert.equal(scheduled[1].burst().count, 5)
    const source = planPool({
      capacity: 4,
      events: ['contact'],
      eventCapacity: 3,
      plane: { response: 'kill', normal: [0, 1, 0] },
    })
    assert.throws(
      () =>
        planGraph(
          new Map([
            ['rocket', source],
            ['impact', producer],
          ]),
          [scheduled[1]],
        ),
      bad('/events/routes/0/target'),
    ) // raw pools lack authored event clocks
  }
  for (const track of [{ every: 0.5 }, { every: 0.001, duration: 5 }])
    assert.throws(() => eventRoutes(authored(track), () => template), bad('/timeline/onImpact/every'))
})

test('edges retain declaration order within a DAG and reject cycles or unavailable kinds', async () => {
  const path = '/events/routes/0'
  const graph = planGraph(plans, [
    { ...edge, source: 'b', target: 'c' },
    edge,
    { ...edge, target: 'c', kind: 'death' },
  ])
  assert.deepEqual(graph.order, ['a', 'b', 'c'])
  assert.deepEqual(
    graph.nodes.get('c').inputs.map(x => x.i),
    [0, 2],
  )
  assert.throws(() => planGraph(plans, [edge, { ...edge, source: 'b', target: 'a' }]), /cyclic/)
  assert.throws(() => planGraph(plans, []), bad('/events/routes'))
  for (const [field, value, pointer = field] of [
    ['unknown', true],
    ['source', 'none'],
    ['target', 'none'],
    ['target', 'a'],
    ['kind', 'contact'],
    ['kind', 'other'],
    ['inheritPosition', 0],
    ['normalSpeed', Infinity],
    ['inheritVelocity', 3.6e39],
    ['burst', { ...template, count: 0 }, 'burst/count'],
    ['burst', { ...template, count: 2 ** 31 }, 'burst/count'],
    ['burst', { ...template, velocity: [1, 2] }, 'burst/velocity'],
    ['burst', { ...template, duration: 1 }, 'burst/duration'],
  ])
    assert.throws(() => planGraph(plans, [{ ...edge, [field]: value }]), bad(path + '/' + pointer))
  const small = new Map([
    ['a', producer],
    ['b', planPool({ capacity: 3, commandCapacity: 1 })],
  ])
  assert.throws(() => planGraph(small, [edge, edge]), bad('/events/routes/1/target'))
  assert.throws(() => planGraph(small, [{ ...edge, source: 'b', target: 'a' }]), bad(path + '/source'))
  const inert = new Map([
    ['a', planPool({ capacity: 1, eventCapacity: 1 })],
    ['b', producer],
  ])
  assert.throws(() => planGraph(inert, [{ ...edge, kind: 'contact' }]), bad(path + '/kind'))
  await assert.rejects(
    createGpuEventGraph({ pools: { 'a/b': {} }, routes: [edge] }),
    bad('/events/pools/a~1b'),
  )
})

test('device limits include both routing storage buffers, aligned constants and scan scratch', () => {
  const plan = planGraph(plans, [edge])
  assert.deepEqual(checkGraphLimits(plan, capabilities), { scratch: 32, stride: 256, constants: 256 })
  for (const edit of [
    { maxStorageBuffersPerShaderStage: 7 },
    { maxBindGroups: 1 },
    { maxUniformBufferBindingSize: 15 },
    { maxComputeWorkgroupsPerDimension: 0 },
    { maxStorageBufferBindingSize: 31 },
    { maxBufferSize: 255 },
  ])
    assert.throws(() => checkGraphLimits(plan, { ...capabilities, ...edit }), /events\/device/)
})

test('device birth reservations preserve host batches, cancellation, rollback and uint32 limits', () => {
  const commands = new PoolCommands(producer)
  const incoming = { template, path: '/events/routes/0/burst', eventCapacity: 3 }
  commands.emit({ ...template, count: 0xffff_fffe })
  assert.throws(() => commands.prepare(0, {}, [incoming]), bad('/events/routes/0/burst/count'))
  commands.reset()
  const first = commands.emit(template)
  const pending = commands.prepare(0, {}, [incoming]),
    bytes = pending.data.slice()
  assert.deepEqual(pending.batches, [first + 1])
  assert.equal(pending.data[2], template.count)
  assert.equal(pending.data[3], 1)
  assert.equal(pending.data[36], 2)
  const retry = commands.prepare(0, {}, [incoming])
  assert.deepEqual(retry.data, bytes)
  retry.commit()
  commands.kill(first + 1, 0)
  assert.equal(commands.emit(template), first + 2)
})

test('depth settings and camera inputs fail before command commitment', () => {
  const plane = { response: 'bounce', normal: [0, 1, 0] }
  for (const [depth, field] of [
    [null, ''],
    [{ response: 'missing' }, '/response'],
    [{ response: 'kill', once: 1 }, '/once'],
    [{ response: 'slide', friction: null }, '/friction'],
    [{ response: 'bounce', restitution: -0.1 }, '/restitution'],
    [{ response: 'kill', camera: {} }, '/camera'],
  ])
    assert.throws(() => planPool({ capacity: 4, depth }), bad('/pool/depth' + field))
  assert.throws(() => planPool({ capacity: 4, depth: { response: 'bounce' }, plane }), bad('/pool/depth'))
  const plan = planPool({ capacity: 4, depth: { response: 'kill' } })
  checkLimits(plan, capabilities)
  assert.throws(
    () => checkLimits(plan, { ...capabilities, maxSampledTexturesPerShaderStage: 0 }),
    bad('/pool/device/depth'),
  )
  const commands = new PoolCommands(plan)
  commands.emit(template)
  assert.throws(() => commands.prepare(0.5, {}), bad('/pool/inputs/depth'))
  assert.throws(() => commands.prepare(0.5, { depth: { texture: {} } }), bad('/pool/inputs/depth/texture'))
  assert.throws(() => commands.prepare(0.5, { depth: { stale: true } }), bad('/pool/inputs/depth/stale'))
  assert.equal(commands.prepare(0, {}).requested, 2)
  assert.equal(commands.time, 0)
})
