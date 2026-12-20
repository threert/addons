import { check, child } from '../../error.ts'
import { fields, integer } from '../../diagnostics/json.ts'
import type { SimulationCacheOptions } from './types.ts'

export interface Region {
  readonly page: number
  readonly offset: number
  readonly size: number
}
export interface CacheLayout {
  readonly pages: readonly number[]
  readonly regions: readonly Region[]
  readonly capacity: number
  readonly overflow: 'evict-oldest' | 'error'
  readonly frameBytes: number
  readonly backupBytes: number
  readonly allocatedBytes: number
  readonly comparisonBytes: number
  readonly maxBytes: number
  readonly maxReadbackBytes: number
  readonly resultBytes: number
  readonly jobStride: number
  readonly jobBytes: number
}

/** The comparison kernel binds a page at a time. Pages have no alignment
 * holes because every region is copied as a whole and addressed in words. */
export function layout(
  sizes: readonly number[],
  preview: boolean,
  options: SimulationCacheOptions,
  limits: Pick<
    GPUSupportedLimits,
    'maxBufferSize' | 'maxStorageBufferBindingSize' | 'minUniformBufferOffsetAlignment'
  >,
): CacheLayout {
  const path = '/cache'
  fields(options, path, ['capacity', 'maxBytes', 'maxReadbackBytes', 'overflow'])
  const { maxBytes = 64 * 1024 ** 2, maxReadbackBytes = 8 * 1024 ** 2, overflow = 'evict-oldest' } = options
  integer(maxBytes, path + '/maxBytes', 1)
  integer(maxReadbackBytes, path + '/maxReadbackBytes', 1)
  if (options.capacity !== undefined) integer(options.capacity, path + '/capacity', 1, 4096)
  check(
    overflow === 'evict-oldest' || overflow === 'error',
    path + '/overflow',
    'expected evict-oldest or error',
  )
  const pageLimit = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize, 0xffff_fffc)
  const pages: number[] = [],
    regions: Region[] = []
  let frameBytes = 0
  check(sizes.length, path + '/layers', 'no state to capture')
  for (const [i, size] of sizes.entries()) {
    check(
      Number.isSafeInteger(size) && size > 0 && size % 4 === 0 && size <= pageLimit,
      child(path + '/buffers', i),
      'buffer must fit a storage binding and contain whole 32-bit words',
    )
    if (!pages.length || pages[pages.length - 1] + size > pageLimit) pages.push(0)
    const page = pages.length - 1
    regions.push({ page, offset: pages[page], size })
    pages[page] += size
    frameBytes += size
  }
  const jobStride = Math.max(16, limits.minUniformBufferOffsetAlignment)
  const jobBytes = (sizes.length - 1) * jobStride + 16,
    resultBytes = 16 * sizes.length
  check(
    Number.isSafeInteger(frameBytes) &&
      jobBytes <= Math.min(limits.maxBufferSize, 0xffff_ffff) &&
      resultBytes <= pageLimit,
    path + '/buffers',
    'cache metadata exceeds device limits',
  )
  const comparisonBytes = resultBytes + jobBytes
  const backupBytes = preview ? frameBytes : 0
  const free = maxBytes - backupBytes - comparisonBytes
  const capacity = options.capacity ?? Math.max(1, Math.min(16, Math.floor(free / frameBytes)))
  const allocatedBytes = capacity * frameBytes + backupBytes + comparisonBytes
  check(
    Number.isSafeInteger(allocatedBytes) && allocatedBytes <= maxBytes,
    path + '/maxBytes',
    'cache requires ' +
      allocatedBytes +
      ' GPU bytes for ' +
      capacity +
      ' frame(s), including ' +
      backupBytes +
      ' backup bytes',
  )
  return {
    pages,
    regions,
    capacity,
    overflow,
    frameBytes,
    backupBytes,
    allocatedBytes,
    comparisonBytes,
    maxBytes,
    maxReadbackBytes,
    resultBytes,
    jobStride,
    jobBytes,
  }
}
