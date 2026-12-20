import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutOf, header } from '../../src/channels/layout.ts'
import { ChannelOwners } from '../../src/webgpu/channels/owners.ts'
import { decodeRing } from '../../src/webgpu/channels/snapshot.ts'
import { createChannelCache } from '../../src/webgpu/cache/channels.ts'
import { location } from '../../src/webgpu/cache/location.ts'
import { layout } from '../../src/webgpu/cache/layout.ts'
import { authoredColumns } from '../../src/webgpu/diagnostics/columns.ts'
import { EffectError } from '../../src/error.ts'
import { explainError } from '../../src/diagnostics/errors.ts'

const registry = layoutOf({
  first: { capacity: 3, lifetime: 0.125, overflow: 'drop-oldest', fields: { number: 'uint' } },
  hits: {
    capacity: 2,
    lifetime: 1,
    overflow: 'drop-oldest',
    fields: { spot: 'vec3', energy: 'float', sourceId: 'uint' },
  },
})
const hits = registry.rings.get('hits')

test('saved channel rows preserve source, publisher, wrap order, typed lanes and counters', () => {
  const bytes = new ArrayBuffer(hits.words * 4)
  const u = new Uint32Array(bytes),
    f = new Float32Array(bytes)
  u.set([1, 2, 4, 2, 3, 1])
  for (let row = 0; row < 2; row++) {
    const i = header + row * hits.stride
    u.set([18 - row, 12, 123, 1, 8, row, 5], i)
    f.set([1.5, 2, -1, 0.125], i + 7)
    u[i + 11] = 0xffffffff - row
  }
  const data = decodeRing(bytes, hits, ['', 'source'], 18, 12.125)
  assert.deepEqual(
    data.messages.map(m => m.epoch),
    [17, 18],
  )
  assert.deepEqual(
    data.messages.map(m => m.data.sourceId),
    [0xfffffffe, 0xffffffff],
  )
  assert.deepEqual(data.messages[0].data.spot, [1.5, 2, -1])
  assert.equal(data.messages[1].publisher, 5)
  assert.equal(data.messages[0].source, 'source')
  assert.equal(data.messages[1].time, 12.000123)
  assert.deepEqual([data.published, data.dropped, data.expired, data.faults], [4, 2, 3, 1])
})

test('word addresses map to the correct physical bank, row and data component', () => {
  const source = { pointer: '/channels', bank: 1, rings: registry.rings }
  const at = n => location(source, hits.base + n)
  assert.equal(at(0).pointer, '/channels/hits/banks/1/head')
  assert.equal(at(5).field, 'faults')
  assert.equal(at(header + 6).field, 'publisher')
  assert.deepEqual(at(header + hits.stride + 9), {
    pointer: '/channels/hits/banks/1/rows/1/data/spot/2',
    field: 'spot[2]',
  })
  assert.equal(at(header + 11).pointer, '/channels/hits/banks/1/rows/0/data/sourceId')
})

test('prewarmed slots stay dormant and a changed lease retires before membership changes', () => {
  const owners = new ChannelOwners()
  const p = {},
    q = {}
  const release = owners.attach(p, false)
  const drop = owners.attach(q, true)
  const layers = new Map([['spark', { pool: q }]])
  assert.deepEqual([...owners.active.keys()], [p])
  const retired = []
  const claim = () =>
    owners.claim({
      resume() {},
      retire() {
        retired.push([...owners.active.keys()])
      },
    })
  const one = claim()
  assert.throws(claim, e => e.pointer === '/cache/channels')
  owners.slot(layers, true)
  one()
  assert.deepEqual(retired, [[p]])
  const two = claim()
  owners.slot(layers, false)
  two()
  assert.deepEqual(retired, [[p], [p, q]])
  drop()
  release()
  assert.equal(owners.active.size, 0)
})

test('one registry per frame and a separate live backup contribute to the hard GPU budget', () => {
  const sizes = [576, 64, 64, registry.bytes, registry.bytes, 16]
  const limits = {
    maxBufferSize: 2048,
    maxStorageBufferBindingSize: 1024,
    minUniformBufferOffsetAlignment: 256,
  }
  const plan = layout(sizes, true, { capacity: 2 }, limits)
  assert.equal(plan.frameBytes, 704 + registry.bytes * 2 + 16)
  assert.equal(plan.allocatedBytes, 3 * plan.frameBytes + plan.comparisonBytes)
  assert.throws(
    () => layout(sizes, true, { capacity: 2, maxBytes: plan.allocatedBytes - 1 }, limits),
    e => e.pointer === '/cache/maxBytes',
  )
})

test('cache diagnostics identify the failing phase and reject non-registry inputs', async () => {
  await assert.rejects(createChannelCache({}, {}), e => e.pointer === '/cache/channels')
  const info = p => explainError(new EffectError(p, 'bad request'))
  assert.equal(info('/cache/channels/epoch').code, 'cache-state')
  assert.equal(info('/cache/channels/read/hits').channel, 'hits')
  assert.match(info('/cache/channels/members').fix, /createChannelCache/)
})

test('private local and sweep columns do not shift particle ancestry', () => {
  const columns = authoredColumns({
    layout: { stride: 16 * (7 + 2 + 1 + 7 + 4 + 3) },
    provenance: { columns: 2 },
    attachment: 'origin',
    motionColumns: 7,
    poseColumns: 4,
    profile: { motion: { sweep: { kind: 'wake' } } },
  })
  const offsets = Object.fromEntries(columns.map(c => [c.name, c.start]))
  assert.equal(offsets.origin, 28)
  assert.equal(offsets.originOffset, 36)
  assert.equal(offsets.localPosition, 40)
  assert.equal(offsets.wake, 60)
  assert.equal(offsets.axisX, 68)
})
