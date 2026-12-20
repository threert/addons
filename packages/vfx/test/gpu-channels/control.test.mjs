import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, EffectError, planExecution, VfxPlayer } from '../../src/index.ts'
import { captureChannelBursts, checkedDefinitions } from '../../src/channels/index.ts'
import { layoutOf } from '../../src/channels/layout.ts'
import { createGpuChannels } from '../../src/webgpu/channels/index.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { hostPlans } from '../../src/execution/host.ts'
import { planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { spec } from '../spec.ts'
import { channelBursts, receiver, registry, sender } from './fixture.ts'

const materials = new Map([['frost', spec('frost', ['power'])]])
const compile = e => compileEffect(e, { materials, meshes: new Set() })
const options = {
  pool: { mode: 'required', eventCapacity: 4, maxActivations: 2 },
  maxPlays: 2,
  capabilities: { compute: true },
  gpuChannels: registry,
  channelBursts,
}
const at = pointer => error => error instanceof EffectError && error.pointer === pointer
const reject = (work, path) => assert.throws(work, at(path))

test('device channel schema is snapshotted and ring storage includes only actual column lanes', () => {
  const raw = structuredClone(registry)
  const checked = checkedDefinitions(raw)
  raw.hits.fields.serial = 'vec3'
  assert.equal(checked.hits.fields.serial, 'uint')
  assert.ok(Object.isFrozen(checked.hits.fields))
  const { rings, bytes } = layoutOf(checked)
  assert.equal(bytes, 4 * (12 + 257 * (7 + 5) + 12 + 4 * (7 + 1)))
  assert.equal(rings.get('trail').base, 12 + 257 * (7 + 5))
  assert.deepEqual({ ...rings.get('hits').columns }, { spot: 7, energy: 10, serial: 11 })
  assert.equal(rings.get('hits').micros, 500000)
})

test('invalid channel policies, unregistered native options and oversized banks fail before allocation', async () => {
  reject(() => checkedDefinitions({}), '/gpuChannels')
  for (const [key, value] of [
    ['capacity', 0],
    ['capacity', 2 ** 21],
    ['lifetime', 0.1e-6],
    ['lifetime', 2 ** 32],
    ['overflow', 'error'],
    ['fields', {}],
    ['fields', Object.fromEntries(Array.from({ length: 65 }, (_, i) => ['a' + i, 'float']))],
  ]) {
    reject(() => checkedDefinitions({ hits: { ...registry.hits, [key]: value } }), '/gpuChannels/hits/' + key)
  }
  reject(
    () => checkedDefinitions({ hits: { ...registry.hits, fields: { x: 'number' } } }),
    '/gpuChannels/hits/fields/x',
  )
  reject(() => planPool({ capacity: 1, gpuChannels: {} }), '/gpuChannels')
  reject(() => planPool({ capacity: 1, subscribe: { channel: 'hits' } }), '/pool/gpuChannels')
  reject(
    () => planPool({ capacity: 1, publish: { on: 'birth', channel: 'hits', data: {} } }),
    '/pool/gpuChannels',
  )
  const limits = { maxBufferSize: 4096, maxStorageBufferBindingSize: 4096 }
  const device = {
    limits,
    createBuffer() {
      assert.fail('unexpected allocation')
    },
  }
  await assert.rejects(createGpuChannels(device, registry), at('/gpuChannels'))
})

test('offline reservations account for burst multiplicity, independent play slots and scan work', () => {
  const doc = compile(receiver())
  const { sensor, flare } = planExecution(doc, options)
  assert.deepEqual(sensor.pool.channels, ['hits'])
  assert.equal(sensor.pool.channelWorkgroups, 1)
  assert.equal(sensor.pool.uploadBytes, 2 * (64 + 16 + 128 + 16))
  const p = flare.pool
  assert.equal(p.capacity, (257 + 2) * 2)
  assert.equal(p.slots, 2)
  assert.equal(p.commandCapacity, 3)
  assert.equal(p.recordBytes, 16 * (7 + 1 + 3 + 1))
  assert.equal(p.channelWorkgroups, 2 * 3 + 5 + 2)
  assert.equal(p.uploadBytes, 2 * (64 + 16 + 128 * 3 + 16))
  assert.deepEqual(p.channelBurst, channelBursts.Receiver.flare)
  assert.ok(Object.isFrozen(p.channelBurst))
  const both = planPools([compile(sender()), doc], {
    ...options,
    capabilities: checkedCapabilities(options.capabilities),
  })
  const host = hostPlans(both).get(doc)
  assert.deepEqual(Object.keys(host.program.data.channels), [])
  assert.deepEqual(Object.keys(host.program.data.emitters), [])
  assert.deepEqual(Object.keys(doc.data.channels), ['hits'])
  reject(
    () =>
      planExecution(doc, { ...options, capabilities: { compute: true, maxStorageBuffersPerShaderStage: 6 } }),
    '/pool/device',
  )
  reject(
    () =>
      planExecution(doc, { ...options, capabilities: { compute: true, maxStorageBufferBindingSize: 4096 } }),
    '/gpuChannels',
  )
  reject(() => planExecution(doc, { ...options, pool: { mode: 'auto', maxBytes: 0 } }), '/pool/maxBytes')
  reject(() => planExecution(doc, { ...options, pool: undefined }), '/gpuChannels')
  reject(() => planExecution(doc, { ...options, gpuChannels: undefined }), '/channelBursts')
})

test('unknown names, unsupported tracks and type mismatches reject with their JSON pointers', () => {
  const receive = compile(receiver())
  const base = '/channelBursts/Receiver/flare',
    mapping = channelBursts.Receiver.flare
  const bind = patch => ({ Receiver: { flare: { ...mapping, ...patch } } })
  const plan = channelBursts => planExecution(receive, { ...options, channelBursts })
  reject(() => captureChannelBursts(bind({ extra: 1 })), base + '/extra')
  for (const bad of [undefined, () => 3, NaN, new Set(), BigInt(32)])
    reject(() => captureChannelBursts(bind({ position: bad })), base + '/position')
  reject(() => captureChannelBursts({ Receiver: { flare: null } }), base)
  reject(
    () => checkedDefinitions({ hits: { ...registry.hits, lifetime: NaN } }),
    '/gpuChannels/hits/lifetime',
  )
  reject(() => plan({ Unknown: { flare: mapping } }), '/channelBursts/Unknown')
  reject(() => plan({ Receiver: { bad: mapping } }), '/channelBursts/Receiver/bad')
  for (const [key, value] of [
    ['track', 'watch'],
    ['track', 'absent'],
    ['source', ' '],
    ['channel', 'trail'],
    ['channel', 'bad'],
    ['gain', 'serial'],
    ['position', 'serial'],
    ['normal', 'other'],
    ['velocity', 'energy'],
    ['tint', 'energy'],
  ])
    reject(() => plan(bind({ [key]: value })), base + '/' + key)
  const delayed = receiver()
  delayed.timeline.echo.start = 0.01
  reject(() => planExecution(compile(delayed), options), base + '/track')
  const idle = receiver()
  idle.finish = 'idle'
  reject(() => planExecution(compile(idle), options), '/finish')
  const appearance = receiver()
  appearance.signals.message.color = 'color'
  appearance.layers.flare.inputs.tint = { event: 'color' }
  reject(() => planExecution(compile(appearance), options), base + '/tint')
  assert.equal(
    planExecution(compile(appearance), { ...options, channelBursts: bind({ tint: 'spot' }) }).flare.path,
    'compute',
  )
  const wrong = structuredClone(registry)
  wrong.hits.fields.energy = 'uint'
  reject(
    () => planExecution(receive, { ...options, gpuChannels: wrong }),
    '/data/channels/hits/fields/energy',
  )
})

test('independent host simulation verifies contact payload, trigger multiplicity and drop-newest', () => {
  const player = new VfxPlayer()
  try {
    const pub = player.play(compile(sender())),
      sub = player.play(compile(receiver()))
    player.update(0)
    player.update(0.125)
    const hits = pub.data.read('hits')
    assert.equal(hits.length, 2)
    for (const [i, m] of hits.entries()) {
      assert.equal(m.source, 'shards')
      assert.equal(m.time, 0.1)
      assert.equal(m.data.serial, i)
      assert.equal(m.data.energy, 0.875)
      assert.ok(Math.abs(m.data.spot[2]) < 1e-6)
      assert.equal(m.data.spot[0], 0.625)
    }
    assert.deepEqual(
      pub.data.read('trail').map(m => m.data.serial),
      [0, 1, 2, 0],
    )
    assert.equal(pub.data.stats.dropped, 2)
    assert.deepEqual(sub.data.read('hits'), [])
    const sample = () => sub.frame.data.particle(sub.frame.bursts[0], 0)
    assert.equal(sample().attributes.work, 0.125)
    for (const { id, source, data } of hits) sub.data.send('hits', { id, source, data })
    player.update(0.025)
    const sensor = sample()
    assert.equal(sensor.attributes.work, 1)
    assert.equal(sensor.attributes.ordinal, 1)
    assert.equal(sensor.materials.main.power, 0.875)
    assert.equal(sensor.offset[0], 0.625)
    player.update(0.475)
    assert.equal(sample().attributes.ordinal, 19)
  } finally {
    player.dispose()
  }
})
