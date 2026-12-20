import { check } from '../error.ts'
import type { Channel } from '../data/types.ts'

type Registry = Readonly<Record<string, Channel>>
/** All offsets are in uint32 words. Each committed/working bank contains
 * consecutive independent rings. A message is stamp, sender identity, payload. */
export const header = 12,
  prefix = 7
export interface Ring {
  readonly name: string
  readonly spec: Channel
  readonly base: number
  readonly stride: number
  readonly words: number
  readonly seconds: number
  readonly micros: number
  readonly columns: Readonly<Record<string, number>>
}
export function layoutOf(definitions: Registry) {
  let base = 0
  const rings = new Map<string, Ring>()
  for (const [name, spec] of Object.entries(definitions)) {
    const us = Math.round(spec.lifetime * 1e6)
    const columns: Record<string, number> = Object.create(null)
    let stride = prefix
    for (const [key, type] of Object.entries(spec.fields)) {
      columns[key] = stride
      stride += type === 'vec3' ? 3 : 1
    }
    const words = header + spec.capacity * stride
    rings.set(name, {
      name,
      spec,
      base,
      stride,
      words,
      seconds: Math.floor(us / 1e6),
      micros: us % 1e6,
      columns,
    })
    base += words
  }
  return { rings, bytes: base * 4 }
}

interface Limits {
  readonly maxBufferSize: number
  readonly maxStorageBufferBindingSize: number
  readonly maxStorageBuffersPerShaderStage: number
  readonly maxUniformBufferBindingSize?: number
  readonly maxUniformBuffersPerShaderStage?: number
  readonly maxBindingsPerBindGroup?: number
  readonly maxBindGroups?: number
  readonly maxComputeWorkgroupsPerDimension: number
  readonly maxComputeInvocationsPerWorkgroup: number
  readonly maxComputeWorkgroupSizeX: number
  readonly maxComputeWorkgroupStorageSize?: number
}

export function checkedLayout(definitions: Registry, limits: Limits) {
  const layout = layoutOf(definitions),
    { rings, bytes } = layout,
    path = '/gpuChannels'
  check(
    bytes <= Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize, 4 * 0xffffffff),
    path,
    'retained channel bank exceeds device storage limits',
  )
  check(
    limits.maxStorageBuffersPerShaderStage >= 3 &&
      (limits.maxUniformBufferBindingSize ?? 65536) >= 16 &&
      (limits.maxUniformBuffersPerShaderStage ?? 12) >= 1 &&
      (limits.maxBindingsPerBindGroup ?? 1000) >= 4 &&
      (limits.maxBindGroups ?? 4) >= 1 &&
      limits.maxComputeInvocationsPerWorkgroup >= 128 &&
      limits.maxComputeWorkgroupSizeX >= 128 &&
      (limits.maxComputeWorkgroupStorageSize ?? 16384) >= 512 &&
      Math.ceil(rings.size / 64) <= limits.maxComputeWorkgroupsPerDimension,
    path,
    'channel transfer exceeds device compute limits',
  )
  return layout
}
