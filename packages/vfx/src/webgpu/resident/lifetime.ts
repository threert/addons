import { between, mix, type Span } from '../../model.ts'
import { orderHeight, orderWidth, residentMinimum } from '../../execution/resident.ts'

export function levels(count: number) {
  return Math.ceil(Math.log2(count))
}
export function blocks(count: number) {
  return (count >>> 5) + 1
}

function popcount(x: number) {
  x -= (x >>> 1) & 0x55555555
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
}

/** A descending death-time list gives exact live counts, including ties.
 * Its first 'alive' ordinals are the surviving set. A wavelet matrix on
 * those ordinals selects the kth smallest ordinal without scanning the set.
 * Each RGBA32UI texel carries a lifetime plus one 32-bit rank block.
 * Sorting and indexing happen at launch only. */
export function createLifetime(lifetime: Span, seed: number, base: number, count: number) {
  if (!Number.isSafeInteger(count) || count < residentMinimum || count > 1 << 20)
    throw RangeError('Invalid launch index size')
  const depth = levels(count),
    stride = blocks(count)
  const rows = new Uint32Array(orderWidth * orderHeight(count) * 4)
  const values = new Float32Array(rows.buffer),
    times = new Float64Array(count)
  let order = new Uint32Array(count),
    temp = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const raw = mix(seed, base + i)
    values[i * 4] = times[i] = between(lifetime, mix(raw, 0) / 4294967296)
    order[i] = i
  }
  order.sort((a, b) => times[b] - times[a])
  const sorted = new Float64Array(count)
  for (let i = 0; i < count; i++) sorted[i] = times[order[i]]
  for (let level = 0; level < depth; level++) {
    const mask = 1 << (depth - 1 - level),
      first = level * stride
    let ones = 0
    for (let i = 0; i < count; i++)
      if (order[i] & mask) {
        rows[(first + (i >>> 5)) * 4 + 1] |= 1 << (i & 31)
        ones++
      }
    const zeros = count - ones
    let rank = 0
    for (let j = 0; j < stride; j++) {
      const cell = (first + j) * 4
      rows[cell + 2] = rank
      rows[cell + 3] = zeros
      rank += popcount(rows[cell + 1])
    }
    let lo = 0,
      hi = zeros
    for (let i = 0; i < count; i++) {
      const x = order[i]
      temp[x & mask ? hi++ : lo++] = x
    }
    const swap = order
    order = temp
    temp = swap
  }
  function alive(age: number) {
    let lo = 0,
      hi = count
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (age >= sorted[mid] - 1e-10) hi = mid
      else lo = mid + 1
    }
    return lo
  }
  // Only exact host probes or a later CPU fallback need this mirror.
  function prefix(first: number, i: number) {
    const cell = (first + (i >>> 5)) * 4
    return rows[cell + 2] + popcount(rows[cell + 1] & ((1 << (i & 31)) - 1))
  }
  function ordinal(k: number, live: number) {
    if (k < 0 || k >= live || live > count) throw RangeError('Invalid survivor rank')
    if (live === count) return k
    let lo = 0,
      hi = live,
      result = 0
    for (let level = 0; level < depth; level++) {
      const first = level * stride
      const a = prefix(first, lo),
        b = prefix(first, hi)
      const left = hi - lo - (b - a)
      result *= 2
      if (k < left) {
        lo -= a
        hi -= b
      } else {
        k -= left
        const zero = rows[first * 4 + 3]
        lo = zero + a
        hi = zero + b
        result++
      }
    }
    return result
  }
  return { rows, alive, ordinal, hostBytes: rows.byteLength + sorted.byteLength }
}

export type Lifetime = ReturnType<typeof createLifetime>
export interface Survivors {
  index: Lifetime
  alive: number
}
export interface Selection extends Survivors {
  /** Range in this job's unthinned live population. */
  base: number
  total: number
  grant: number
  /** Range in the job's post-budget draw stream. */
  first: number
  drawn: number
}

/** Invert floor((rank + 0.5) * count / grant) < end with an exact
 * integer numerator. Avoid a host loop across all budgeted particles. */
export function grantedPrefix(end: number, count: number, grant: number) {
  return grant === count ? end : grant ? Math.floor((2 * end * grant + count - 1) / (2 * count)) : 0
}
