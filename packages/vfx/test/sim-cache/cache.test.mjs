import test from 'node:test'
import assert from 'node:assert/strict'
import { EffectError } from '../../src/error.ts'
import { layout } from '../../src/webgpu/cache/layout.ts'
import { History } from '../../src/webgpu/cache/history.ts'
import { location } from '../../src/webgpu/cache/location.ts'
import { authoredColumns } from '../../src/webgpu/diagnostics/columns.ts'
import { decodeParticle } from '../../src/webgpu/diagnostics/pool.ts'
import { createSimulationCache } from '../../src/webgpu/cache/index.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'

function fails(fn, pointer) {
  assert.throws(fn, e => e instanceof EffectError && e.pointer === pointer)
}
const limits = {
  maxBufferSize: 4096,
  maxStorageBufferBindingSize: 1024,
  minUniformBufferOffsetAlignment: 256,
}

test('resident pages, preview backup and metadata share a hard byte ceiling', () => {
  const sizes = [800, 64, 256, 768, 16]
  const plan = layout(sizes, true, { capacity: 3 }, limits)
  assert.deepEqual(plan.pages, [864, 1024, 16])
  assert.equal(plan.regions[3].offset, 256)
  assert.equal(plan.regions[2].page, 1)
  assert.equal(plan.frameBytes, 1904)
  assert.equal(plan.jobBytes, 1040)
  assert.equal(plan.resultBytes, 80)
  const maxBytes = 4 * 1904 + 1120
  assert.equal(plan.allocatedBytes, maxBytes)
  assert.equal(layout(sizes, true, { maxBytes }, limits).capacity, 3)
  assert.equal(layout(sizes, false, { maxBytes }, limits).capacity, 4)
  assert.equal(layout(sizes, true, { maxBytes: maxBytes - 1 }, limits).capacity, 2)
  fails(() => layout(sizes, true, { capacity: 3, maxBytes: maxBytes - 1 }, limits), '/cache/maxBytes')
  fails(() => layout(sizes, true, { maxBytes: 4927 }, limits), '/cache/maxBytes')
  fails(() => layout([1028], false, {}, limits), '/cache/buffers/0')
  fails(() => layout([3], false, {}, limits), '/cache/buffers/0')
  fails(() => layout([], true, {}, limits), '/cache/layers')
})

test('cache options reject extra fields, non-integer budgets and invalid providers', async () => {
  for (const [key, value] of [
    ['capacity', 0],
    ['capacity', 10.1],
    ['capacity', 4097],
    ['maxBytes', Infinity],
    ['maxReadbackBytes', 0],
    ['overflow', 'drop'],
    ['overwrite', true],
  ])
    fails(() => layout([16], false, { [key]: value }, limits), '/cache/' + key)
  for (const input of [null, {}, [], 42])
    await assert.rejects(createSimulationCache(input), e => e.pointer === '/cache/layers')
  await assert.rejects(createSimulationCache({ 'x/~': null }), e => e.pointer === '/cache/layers/x~1~0')
})

test('seek handles duplicate times, clock roundoff and branching while ids stay monotonic', () => {
  const h = new History(4, true)
  function capture(time) {
    const { id, slot } = h.reserve()
    const entry = { id, time, layers: {} }
    h.commit(slot, { entry })
    return entry
  }
  fails(() => h.rewind(1), '/cache/count')
  const a = capture(0),
    b = capture(0.1 + 0.2),
    c = capture(0.5),
    d = capture(0.5)
  assert.equal(h.seek(0.3, 'exact'), b.id)
  assert.equal(h.seek(0.5, 'exact'), d.id)
  assert.equal(h.seek(0.3, 'previous'), b.id)
  assert.equal(h.seek(0.38, 'nearest'), b.id)
  h.select(b.id)
  assert.equal(h.rewind(1), a.id)
  const branch = capture(0.25)
  assert.equal(h.seek(0.25, 'exact'), branch.id)
  assert.equal(h.rewind(1), d.id)
  assert.equal(h.lookup(c.id).value.entry, c)
  assert.equal(h.evicted, 1)
  fails(() => h.lookup(a.id), '/cache/id')
  fails(() => h.seek(0.24, 'previous'), '/cache/time')
  fails(() => h.seek(0.251, 'exact'), '/cache/time')
  fails(() => h.seek(0.3, 'unknown'), '/cache/seek')
  fails(() => h.rewind(0), '/cache/count')
  h.clear()
  assert.equal(h.entries.length, 0)
  assert.equal(capture(0.7).id, 6)
  capture(0.3)
  const duplicate = capture(0.1 + 0.2)
  assert.equal(h.seek(0.3, 'exact'), duplicate.id)
  const full = new History(1, false)
  full.commit(full.reserve().slot, { entry: a })
  fails(() => full.reserve(), '/cache/capacity')
  assert.equal(full.lookup(1).value.entry, a)
})

test('comparison translates packed stream words and event addresses to named fields', () => {
  const { layout } = planPool({
    capacity: 4,
    attributes: { marker: { type: 'uint', init: 52 } },
    materialInputs: { packed: { type: 'vec4', components: [0, 1, 2, 3] } },
  })
  const pointer = '/layers/sparks/pool/particles',
    source = { pointer, layout }
  const at = (index, offset) => location(source, (index * layout.stride) / 4 + offset / 4)
  assert.deepEqual(at(2, layout.velocityLifetime + 8), {
    pointer: pointer + '/2/velocity/2',
    field: 'velocity[2]',
  })
  assert.equal(at(1, layout.attributes.marker.offset).field, 'attributes.marker')
  assert.equal(at(3, layout.inputs.packed.offset + 12).pointer, pointer + '/3/inputs/packed/3')
  assert.equal(location({ pointer: '/state', kind: 'header' }, 13).field, 'tick')
  assert.equal(
    location({ pointer: '/events', kind: 'event', eventCapacity: 4 }, 16 + 7).pointer,
    '/events/1/time',
  )
})

test('authored launch, pose seeds and device provenance have matching read and diff addresses', () => {
  const layout = { ...planPool({ capacity: 4 }).layout, stride: 16 * (7 + 2 + 4 + 3) }
  const extra = authoredColumns({ layout, profile: {}, poseColumns: 4, provenance: { columns: 2 } })
  const bytes = new ArrayBuffer(layout.stride)
  new Uint32Array(bytes)[7 * 4] = 0xffff_ffff
  const f = new Float32Array(bytes)
  f[(7 + 2 + 3) * 4 + 1] = 65535
  f[f.length - 1] = 1.5
  const particle = decodeParticle(bytes, layout, 0, extra)
  assert.equal(particle.authored.origin[0], 0xffff_ffff)
  assert.equal(particle.authored.poseKeys[1], 65535)
  assert.equal(particle.authored.launch[3], 1.5)
  const source = { layout, extra, pointer: '/particles' }
  assert.equal(location(source, 28).pointer, '/particles/0/authored/origin/0')
  assert.equal(location(source, 49).pointer, '/particles/0/authored/poseKeys/1')
  assert.equal(location(source, 63).pointer, '/particles/0/authored/launch/3')
})

test('restoring a command checkpoint replays the same fractional tick, ordinal and immutable field table', () => {
  const field = { id: 'base', field: 'wind', radius: 10, position: [0, 0, 0], value: 0.4 }
  const plan = planPool({ capacity: 16, hz: 60, fieldTypes: { wind: 'float' }, fields: [field] })
  const commands = new PoolCommands(plan)
  const emit = { count: 3, position: [0, 0, 0], velocity: [0, 1, 0], lifetime: 0.8 }
  commands.emit(emit)
  fails(() => commands.checkpoint(), '/cache/commands')
  commands.prepare(0.01, {}).commit()
  const cp = commands.checkpoint()
  commands.emit(emit)
  fails(() => cp.restore(), '/cache/commands')
  commands.prepare(0.01, { fields: [] }).commit()
  cp.restore()
  assert.equal(commands.emit(emit), 2)
  const next = commands.prepare(0.01, {})
  assert.equal(next.tick, 1)
  assert.equal(next.frame, 2)
  assert(next.fieldData.byteLength > 0)
  next.commit()
  assert.deepEqual(commands.checkpoint().fields, [field])
})
