import { check, fail } from '../../../error.ts'

// VFXC v1. All numbers and payload words are little endian. The fixed header
// contains magic, version, header bytes, config bytes, clock bytes, state
// bytes, flags and CRC-32. Metadata is UTF-8, followed by zero padding.
export const filePath = '/cache/file'
export const headerBytes = 32
export const metadataLimit = 1024 * 1024
const magic = 0x43584656,
  version = 1
const align = (size: number) => Math.ceil(size / 4) * 4
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

let table: Uint32Array | undefined
export function checksum(bytes: Uint8Array, skip = -1) {
  if (!table)
    table = Uint32Array.from({ length: 256 }, (_, n) => {
      for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
      return n >>> 0
    })
  let value = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    if (i === skip) {
      i += 3
      continue
    }
    value = (value >>> 8) ^ table[(value ^ bytes[i]) & 255]
  }
  return ~value >>> 0
}

function json(value: unknown) {
  const text = JSON.stringify(value)
  check(text.length <= metadataLimit, filePath + '/metadata', 'archive metadata exceeds 1 MiB')
  return new TextEncoder().encode(text)
}

/** Reserve file space only after checking all metadata and payload bounds. */
export function envelope(config: unknown, clock: unknown, size: number) {
  check(littleEndian, filePath + '/format', 'cache files require a little-endian host')
  const schema = json(config),
    state = json(clock)
  const data = headerBytes + align(schema.length + state.length)
  check(data - headerBytes <= metadataLimit, filePath + '/metadata', 'archive metadata exceeds 1 MiB')
  check(
    Number.isSafeInteger(size) && size > 0 && size % 4 === 0 && data + size <= 0xffff_fffc,
    filePath + '/length',
    'archive exceeds the supported file size',
  )
  return (payload: ArrayBuffer) => {
    check(payload.byteLength === size, filePath + '/length', 'incomplete cache readback')
    const bytes = new Uint8Array(data + size),
      words = new Uint32Array(bytes.buffer, 0, 8)
    words.set([magic, version, headerBytes, schema.length, state.length, size, 0])
    bytes.set(schema, headerBytes)
    bytes.set(state, headerBytes + schema.length)
    bytes.set(new Uint8Array(payload), data)
    words[7] = checksum(bytes, 28)
    return bytes.buffer
  }
}

export function unpack(input: ArrayBuffer | Uint8Array, config: unknown, expected: number) {
  const size = filePath + '/length',
    format = filePath + '/format'
  check(littleEndian, format, 'cache files require a little-endian host')
  const view = input instanceof Uint8Array && ArrayBuffer.isView(input)
  check(
    view ? input.buffer instanceof ArrayBuffer : input instanceof ArrayBuffer,
    format,
    'expected ArrayBuffer or Uint8Array',
  )
  const length = input.byteLength
  check(
    length >= headerBytes &&
      length % 4 === 0 &&
      length <= Math.min(0xffff_fffc, expected + headerBytes + metadataLimit),
    size,
    'truncated, unaligned or oversized file',
  )
  const bytes = new Uint8Array(input)

  const head = new Uint32Array(bytes.buffer, bytes.byteOffset, 8)
  check(head[0] === magic && head[2] === headerBytes && head[6] === 0, format, 'expected a VFXC frame')
  check(head[1] === version, filePath + '/version', 'unsupported VFXC version')
  const schema = head[3],
    state = head[4],
    data = headerBytes + align(schema + state)
  check(
    schema > 0 &&
      state > 0 &&
      schema + state <= metadataLimit &&
      head[5] === expected &&
      data + expected === bytes.byteLength,
    size,
    'file layout disagrees with this cache',
  )
  check(head[7] === checksum(bytes, 28), filePath + '/checksum', 'damaged VFXC frame')
  const match = json(config)
  check(
    schema === match.length && match.every((n, i) => n === bytes[headerBytes + i]),
    filePath + '/configuration',
    'pool, stage, event graph or channel configuration does not match',
  )
  const start = headerBytes + schema
  for (let i = start + state; i < data; i++) check(!bytes[i], format, 'nonzero file padding')
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(start, start + state),
    )
    const clock: unknown = JSON.parse(text)
    if (JSON.stringify(clock) === text) return { clock, payload: bytes.subarray(data) }
  } catch {
    /* Report a single format error, including over-nested JSON. */
  }
  return fail(filePath + '/metadata', 'invalid cache metadata')
}
