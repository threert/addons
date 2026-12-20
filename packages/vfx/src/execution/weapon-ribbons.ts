import { check, child, fail } from '../error.ts'
import type { EffectProgram } from '../types.ts'
import { checkedCapabilities, type ExecutionCapabilities, type ExecutionMode } from './index.ts'
import { capturePolicy, defaultPoolBudget, type PoolPolicy, type PoolPlans } from './pool.ts'

export const ribbonPoints = 64
export const ribbonStride = 2 + 2 * ribbonPoints
export const ribbonCommandBytes = 64
export const ribbonHeaderBytes = 16

export function reservedPoolBytes(plans: ReadonlyMap<EffectProgram, PoolPlans>) {
  let bytes = 0
  for (const rows of plans.values())
    for (const row of Object.values(rows))
      if (row.path === 'pool' || row.path === 'stateless') bytes += row.storageBytes
  return bytes
}

export interface WeaponRibbonOptions {
  readonly pool: PoolPolicy
  readonly mode?: ExecutionMode
  readonly maxRibbons?: number
  readonly maxPlays?: number
  /** Bytes already reserved by emitter slots in the same runtime. */
  readonly reservedBytes?: number
  readonly capabilities?: Partial<ExecutionCapabilities>
}
export interface WeaponRibbonPlan {
  readonly path: 'none' | 'standard' | 'gpu'
  readonly pointer?: string
  readonly reason: string
  readonly capacity: number
  readonly slots: number
  readonly tracksPerSlot: number
  readonly pointLimit: number
  readonly buffers: readonly number[]
  readonly deviceBytes: number
  readonly bytesPerSlot: number
  readonly uploadBytes: number
  readonly workgroups: number
  readonly dispatches: number
}

// Each automatic window opens once. Signals can produce arbitrarily many
// overlapping activations, up to the global quality limit. Parts share the
// owning top-level play's reservation and are included in its checkpoint.
export function weaponTracks(p: EffectProgram, capacity: number) {
  let tracks = 0
  for (const { rule } of Object.values(p.tracks)) {
    const layer = p.layers[rule.layer]
    if (rule.kind !== 'window' || layer.type !== 'ribbon' || layer.settings) continue
    if (rule.on) return capacity
    tracks++
  }
  for (const { rule, program } of Object.values(p.parts)) {
    const n = weaponTracks(program, capacity)
    if (n && rule.on) return capacity
    tracks += n
  }
  return Math.min(capacity, tracks)
}

export function planWeaponRibbons(
  programs: readonly EffectProgram[],
  options: WeaponRibbonOptions,
): WeaponRibbonPlan {
  const policy = capturePolicy(options.pool),
    caps = checkedCapabilities(options.capabilities)
  const { maxPlays: slots = 64, maxRibbons: capacity = 128, reservedBytes = 0, mode = 'auto' } = options
  check(
    Number.isSafeInteger(capacity) && capacity >= 0 && capacity * ribbonPoints <= 2 ** 20,
    '/maxRibbons',
    'expected a nonnegative integer within the ribbon sample budget',
  )
  check(Number.isSafeInteger(slots) && slots > 0, '/maxPlays', 'expected a positive integer')
  check(
    Number.isSafeInteger(reservedBytes) && reservedBytes >= 0,
    '/pool/maxBytes',
    'invalid prior device reservation',
  )
  check(['auto', 'compute', 'vertex', 'cpu'].includes(mode), '/mode', 'unknown execution mode')
  const tracks = programs.reduce((n, p) => Math.max(n, weaponTracks(p, capacity)), 0)
  const buffers = Object.freeze(
    tracks
      ? [
          ribbonHeaderBytes + tracks * ribbonCommandBytes,
          16 * ribbonStride * tracks,
          8 * ribbonPoints * tracks,
          20,
          4 * 12,
          6 * 4, // indexed indirect draw and immutable four-vertex quad
        ]
      : [],
  )
  const bytesPerSlot = buffers.reduce((sum, bytes) => sum + bytes, 0)
  const deviceBytes = slots * bytesPerSlot
  const cost = {
    capacity,
    slots,
    tracksPerSlot: tracks,
    pointLimit: ribbonPoints,
    buffers,
    bytesPerSlot,
    deviceBytes,
    uploadBytes: tracks
      ? slots * ribbonHeaderBytes + Math.min(slots * tracks, capacity) * ribbonCommandBytes
      : 0,
    workgroups: tracks ? slots * (2 * Math.ceil(tracks / 64) + 1) : 0,
    dispatches: tracks ? 3 * slots : 0,
  }
  function unsupported(pointer: string, reason: string): WeaponRibbonPlan {
    if (policy.mode === 'required') fail(pointer, reason)
    return Object.freeze({ ...cost, path: 'standard', pointer, reason })
  }
  if (!tracks) return Object.freeze({ ...cost, path: 'none', reason: 'No active weapon ribbon tracks' })
  if (mode === 'cpu' || mode === 'vertex')
    return unsupported('/mode', 'requested mode disables device ribbon history')
  if (!caps.webgpu || !caps.compute)
    return unsupported('/pool/device', 'weapon ribbons require WebGPU compute')
  if (
    caps.maxStorageBuffersPerShaderStage < 4 ||
    (caps.maxBindingsPerBindGroup ?? 1000) < 4 ||
    Math.min(caps.maxComputeWorkgroupSizeX, caps.maxComputeInvocationsPerWorkgroup) < 64 ||
    Math.ceil(tracks / 64) > caps.maxComputeWorkgroupsPerDimension
  )
    return unsupported('/pool/device', 'insufficient bindings or workgroups for weapon ribbon history')
  if (buffers.some((n, i) => n > caps.maxBufferSize || (i < 4 && n > caps.maxStorageBufferBindingSize)))
    return unsupported('/maxRibbons', 'ribbon history exceeds device storage limits')
  if (
    !Number.isSafeInteger(deviceBytes) ||
    deviceBytes > (policy.maxBytes ?? defaultPoolBudget) - reservedBytes
  )
    return unsupported(
      '/pool/maxBytes',
      'weapon ribbon slots require ' + deviceBytes + ' additional device bytes',
    )
  function unsupportedSpan(p: EffectProgram, prefix: string): string | undefined {
    for (const [key, { rule, tailUs }] of Object.entries(p.tracks)) {
      const layer = p.layers[rule.layer]
      if (rule.kind === 'window' && layer.type === 'ribbon' && !layer.settings && tailUs > 0xffffffff)
        return child(prefix + '/timeline', key) + '/tail'
    }
    for (const [key, { program }] of Object.entries(p.parts)) {
      const path = unsupportedSpan(program, child(prefix + '/parts', key))
      if (path) return path
    }
  }
  for (const p of programs) {
    const path = unsupportedSpan(p, '')
    if (path) return unsupported(path, 'weapon ribbon tail exceeds the unsigned microsecond span')
  }
  return Object.freeze({
    ...cost,
    path: 'gpu',
    reason: 'Device endpoint history and independent indexed segments',
  })
}
