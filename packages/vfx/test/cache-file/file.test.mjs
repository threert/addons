import assert from 'node:assert/strict'
import test from 'node:test'
import { EffectError } from '../../src/error.ts'
import { explainError } from '../../src/diagnostics/errors.ts'
import { location } from '../../src/webgpu/cache/location.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { layoutOf } from '../../src/channels/layout.ts'
import { validateDraw, validateRing } from '../../src/webgpu/cache/file/payload.ts'
import { envelope, unpack, metadataLimit, checksum, headerBytes } from '../../src/webgpu/cache/file/format.ts'

const schema = { layers: [{ name: 'particles/Δt', capacity: 1024, hz: 60 }], clockUnits: 'μs' }
const clock = {
  layers: { 'particles/Δt': { issued: 8, tick: 1, elapsed: 1 / 60, remainder: -Number.EPSILON } },
}
const buffer = Uint32Array.of(0xffffffff, 0, 17, 0x80000000).buffer
const file = envelope(schema, clock, buffer.byteLength)(buffer)
const at = key => error => error instanceof EffectError && error.pointer === '/cache/file/' + key
const open = bytes => unpack(bytes, schema, 16)

test('archive diagnostics distinguish configuration failures and packed birth timing', () => {
  const issue = path => explainError(new EffectError('/cache/file/' + path, 'bad file'))
  assert.equal(issue('mode').code, 'cache-target')
  assert.equal(issue('configuration').code, 'cache-target')
  assert.equal(issue('checksum').code, 'cache-state')
  const layout = planPool({ capacity: 3 }).layout
  const state = { layout, pointer: '/particles' }
  const word = layout.stride / 4 + layout.identity / 4 + 3
  assert.equal(location(state, word, 0x00123400).pointer, '/particles/1/birthPhase')
  assert.equal(location(state, word, 1).pointer, '/particles/1/flags')
})
function changed(word, value, recompute = false) {
  const copy = file.slice(0),
    u = new Uint32Array(copy)
  u[word] = value
  if (recompute) u[7] = checksum(new Uint8Array(copy), 28)
  return copy
}

test('little-endian VFXC preserves all raw words and UTF-8 metadata in sliced Node buffers', () => {
  assert.equal(checksum(new TextEncoder().encode('123456789')), 0xcbf43926)
  assert.equal(new TextDecoder().decode(file.slice(0, 4)), 'VFXC')
  assert.equal(new DataView(file).getUint32(4, true), 1)
  const padded = Buffer.concat([Buffer.alloc(5), Buffer.from(file), Buffer.alloc(3)])
  const loaded = open(padded.subarray(5, -3))
  assert.deepEqual(loaded.clock, clock)
  assert.deepEqual(loaded.payload, new Uint8Array(buffer))
  assert.deepEqual(file, envelope(schema, loaded.clock, 16)(loaded.payload.slice().buffer))
})

test('wrong image kind, metadata length, version and frame byte count reject before decoding payloads', () => {
  for (const bad of [
    undefined,
    null,
    {},
    [],
    new Uint16Array(file),
    new DataView(file),
    new SharedArrayBuffer(16),
  ])
    assert.throws(() => open(bad), at('format'))
  for (let n = 0; n < file.byteLength; n++) assert.throws(() => open(file.slice(0, n)), at('length'))
  assert.throws(() => open(changed(0, 0)), at('format'))
  assert.throws(() => open(changed(1, 2)), at('version'))
  assert.throws(() => open(changed(2, headerBytes + 4)), at('format'))
  assert.throws(() => open(changed(6, 1)), at('format'))
  for (const i of [3, 4, 5])
    for (const n of [0, 0xffffffff]) assert.throws(() => open(changed(i, n)), at('length'))
  assert.throws(() => open(Buffer.concat([Buffer.from(file), Buffer.alloc(4)])), at('length'))
  assert.throws(() => unpack(file, { ...schema, clockUnits: 'ms' }, 16), at('configuration'))
  assert.throws(() => envelope(schema, clock, 0), at('length'))
  assert.throws(() => envelope('a'.repeat(metadataLimit), clock, 16), at('metadata'))
})

test('checksum covers metadata, payload, padding and the stored integrity word', () => {
  const original = new Uint32Array(file)
  for (let i = 7; i < original.length; i++)
    assert.throws(() => open(changed(i, original[i] ^ 1)), at('checksum'))
  const invalid = file.slice(0)
  const words = new Uint32Array(invalid)
  const bytes = new Uint8Array(invalid)
  bytes[headerBytes + words[3]] = 0xff
  words[7] = checksum(bytes, 28)
  assert.throws(() => open(invalid), at('metadata'))
})

test('draw count, offsets, channel indices and message owners are validated independently of the checksum', () => {
  const good = Uint32Array.of(6, 4, 0, 0, 2, 2)
  const draw = u => validateDraw(u, 4, '/cache/file/draw')
  draw(good)
  draw(new Uint32Array(16))
  for (const [i, n] of [
    [0, 0],
    [0, 7],
    [1, 5],
    [2, 1],
    [3, 1],
    [4, 5],
    [5, 5],
  ]) {
    const copy = good.slice()
    copy[i] = n
    assert.throws(() => draw(copy), at('draw'))
  }
  const ring = layoutOf({
    cue: { capacity: 2, lifetime: 0.25, overflow: 'drop-oldest', fields: { level: 'float' } },
  }).rings.get('cue')
  const words = new Uint32Array(ring.words)
  words[1] = 2
  words.set([1, 0, 888, 1, 3, 0, 1, 0], 12)
  words.set([2, 0, 999, 1, 4, 1, 1, 0], 20)
  const senders = new Map([
    [1, { source: 1, issued: 4, channel: 'cue' }],
    [2, { source: 1, issued: 2, channel: 'wrong' }],
  ])
  const validate = input => validateRing(input, ring, 2, senders, '/cache/file/ring')
  validate(words)
  for (const [i, n] of [
    [0, 2],
    [1, 3],
    [12, 3],
    [14, 1e6],
    [15, 0],
    [15, 2],
    [16, 0],
    [18, 2],
    [19, 0x7fc00000],
    [22, 2],
  ]) {
    const copy = words.slice()
    copy[i] = n
    assert.throws(() => validate(copy), at('ring'))
  }
})
