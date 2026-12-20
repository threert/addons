import type { ParticleSort } from '../types.ts'

export type SortKeys = Float32Array | Uint32Array
type Order = NonNullable<ParticleSort['order']>

/** Four stable byte passes. The unsigned transform preserves float order,
 * including negative values. Descending flips only the key, never the tie. */
export function createParticleOrder(capacity: number) {
  const indices = new Uint32Array(capacity),
    scratch = new Uint32Array(capacity)
  const encoded = new Uint32Array(capacity),
    offsets = new Uint32Array(256)
  return (keys: SortKeys, order: Order = 'descending') => {
    if (!(keys instanceof Float32Array || keys instanceof Uint32Array))
      throw TypeError('Expected Float32Array or Uint32Array particle keys')
    const n = keys.length
    if (n > capacity) throw RangeError('Particle sort capacity exceeded')
    if (order !== 'ascending' && order !== 'descending') throw TypeError('Unknown particle sort order')
    const mask = order === 'ascending' ? 0 : 0xffff_ffff
    const floats = keys instanceof Float32Array
    const bits = new Uint32Array(keys.buffer, keys.byteOffset, n)
    for (let i = 0; i < n; i++) {
      let k = bits[i]
      if (floats) {
        if (!Number.isFinite(keys[i])) throw RangeError('Non-finite particle sort key at ' + i)
        if (keys[i] === 0) k = 0
        k ^= k >>> 31 ? 0xffff_ffff : 0x8000_0000
      }
      encoded[i] = k ^ mask
      indices[i] = i
    }
    let from = indices,
      to = scratch
    for (let shift = 0; shift < 32; shift += 8) {
      offsets.fill(0)
      for (let i = 0; i < n; i++) offsets[(encoded[i] >>> shift) & 255]++
      let start = 0
      for (let j = 0; j < 256; j++) {
        const size = offsets[j]
        offsets[j] = start
        start += size
      }
      for (let i = 0; i < n; i++) {
        const index = from[i]
        to[offsets[(encoded[index] >>> shift) & 255]++] = index
      }
      const swap = to
      to = from
      from = swap
    }
    return indices.subarray(0, n)
  }
}

/** Source indices in draw order. Equal keys keep submission order in both
 * directions. The source array is never changed. */
export function stableParticleOrder(keys: SortKeys, order: Order = 'descending'): Uint32Array {
  if (!(keys instanceof Float32Array || keys instanceof Uint32Array))
    throw TypeError('Expected Float32Array or Uint32Array particle keys')
  return createParticleOrder(keys.length)(keys, order)
}

/** One 64-lane workgroup sorts 128 pairs locally. Each extra level needs
 * one dispatch per cross-block jump and one to finish the local jumps. */
export const sortBlock = 128
export function particleSortCost(sort: ParticleSort, capacity: number, bindingComponents: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 2 ** 30)
    throw RangeError('Invalid particle sort capacity')
  if (!Number.isSafeInteger(bindingComponents) || bindingComponents < 0 || bindingComponents > 20)
    throw RangeError('Invalid particle sort material width')
  const exponent = Math.ceil(Math.log2(capacity)),
    padded = 2 ** exponent
  const levels = Math.max(0, exponent - 7)
  const merges = (levels * (levels + 3)) / 2
  const custom = sort.by === 'attribute' ? 4 * capacity : 0
  const controls = 256 * Math.max(1, merges)
  const uploadedBytes = 48 + custom
  const deviceBytes = uploadedBytes + controls + padded * 8 + capacity * 4 * (28 + bindingComponents)
  return {
    deviceBytes,
    uploadedBytes,
    dispatches: merges + 2,
    workgroups: (merges + 1) * Math.ceil(padded / sortBlock) + Math.ceil(capacity / (sortBlock / 2)),
  }
}
