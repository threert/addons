import type { EmitterProfile } from '../model.ts'
import { outputsOf } from '../renderers/index.ts'
import type { DataAccess } from '../data/types.ts'
import type { ExecutionCapabilities, ExecutionMode, ExecutionPath } from './index.ts'
import { supportsState, usesSizeCurve } from './state.ts'
import { hostSource } from './bindings.ts'

/** Motion is scheduled per launch, never per output or camera. */
export const residentMinimum = 256
export const birthStride = 20
export const wakeHistoryLength = 32
export const launchStride = (p: EmitterProfile) => birthStride + (p.motion.sweep ? 4 : 0)
export const varyingLife = (p: EmitterProfile) =>
  typeof p.lifetime !== 'number' && p.lifetime[0] !== p.lifetime[1]
export const orderWidth = 128
export const orderHeight = (count: number) => Math.ceil(count / orderWidth)
export const varyingTransform = (o: EmitterProfile['output']) => !!(o.hinge || Array.isArray(o.gain))
export interface MotionOptions {
  capacity: number
  mode?: ExecutionMode
  capabilities?: Partial<ExecutionCapabilities>
  accesses?: readonly DataAccess[]
  simulation?: unknown
}
export interface MotionPlan {
  readonly path: ExecutionPath
  readonly kind: 'analytic' | 'persistent' | 'reference'
  readonly reason: string
  readonly birthBytes: number
  readonly stateBytes: number
  /** Reservation per entire burst. Only changed snapshots are sent. */
  readonly historyBytes?: number
  /** Immutable lifetime and order-statistic texture for a variable-life burst. */
  readonly orderBytes?: number
  /** Launch-local hinge and gain keys, independent of output visibility. */
  readonly transformBytes?: number
}
function host(reason: string): MotionPlan {
  return Object.freeze({ path: 'cpu', kind: 'reference', reason, birthBytes: 0, stateBytes: 0 })
}

/** Exact view probes and pool limits are checked when a draw is granted. */
export function planMotion(profile: EmitterProfile, options: MotionOptions): MotionPlan {
  const { capacity, mode = 'auto', capabilities: c = {} } = options
  if (!Number.isSafeInteger(capacity) || capacity <= 0) throw RangeError('Invalid motion capacity')
  if (!['cpu', 'vertex', 'auto', 'compute'].includes(mode)) throw TypeError('Unknown motion execution mode')
  if (mode === 'cpu' || mode === 'vertex') return host('Requested ' + mode + ' attributes with CPU motion')
  if (!c.compute || c.webgpu === false) return host('No initialized WebGPU compute device')
  if (capacity < residentMinimum) return host('Small burst below ' + residentMinimum + ' particles')
  if (options.simulation || options.accesses?.length) return host('Host simulation or particle data')
  const variable = varyingLife(profile)
  const outputs = outputsOf(profile).map(([_, o]) => o)
  if (outputs.some(o => o.bindings && Object.values(o.bindings).some(hostSource)))
    return host('Host material binding')
  if (outputs.some(o => typeof o.gain === 'object' && !Array.isArray(o.gain)))
    return host('Host gain attribute')
  const randomFrames = new Set(
    outputs.flatMap(o => (o.atlas?.frame === 'random' ? [o.atlas.columns * o.atlas.rows] : [])),
  )
  if (randomFrames.size > 1) return host('Multiple random atlas frame counts')
  if (outputs.some(o => o.shape.kind === 'trail')) return host('Trail heads require sampled history')
  const { motion: m } = profile,
    v = m.velocity
  if (!variable && m.sweep?.cycle && outputs.some(varyingTransform))
    return host('Per-cycle hinge or gain needs a particle-specific local transform')
  const persistent = supportsState(profile)
  const wake = m.sweep?.kind === 'wake'
  if (!persistent && (m.limit || m.noise || (v && (v.radial || v.orbital.some(x => x !== 0)))))
    return host('Unsupported force or integration history')
  if (
    !variable &&
    !persistent &&
    !v &&
    !m.sweep &&
    m.speed.every(x => x === 0) &&
    m.gravity.every(x => x === 0)
  )
    return host('Stationary centers use the reference path')
  const birthBytes = launchStride(profile) * 4 * capacity,
    stateBytes = persistent ? 32 * capacity : 0
  if (
    !Number.isSafeInteger(birthBytes) ||
    capacity * 96 > Math.min(c.maxBufferSize ?? 268435456, c.maxStorageBufferBindingSize ?? 134217728)
  )
    return host('Particle buffer exceeds device limits')
  if (
    Math.min(c.maxComputeWorkgroupSizeX ?? 256, c.maxComputeInvocationsPerWorkgroup ?? 256) < 64 ||
    Math.ceil(capacity / 64) > (c.maxComputeWorkgroupsPerDimension ?? 65535)
  )
    return host('Motion dispatch exceeds device limits')
  if (
    (c.maxStorageBuffersPerShaderStage ?? 8) <
    Math.max(2, 1 + Number(persistent) + Number(wake) + outputs.length)
  )
    return host('Insufficient storage bindings for all outputs')
  const extra: { orderBytes?: number; transformBytes?: number } = {}
  const size = usesSizeCurve(profile) ? 1 : 0
  if (size && ((c.maxSampledTexturesPerShaderStage ?? 16) < 1 || (c.maxTextureDimension2D ?? 8192) < 17))
    return host('Size-dependent drag requires the appearance curve texture')
  if (variable) {
    const curves = outputs.some(varyingTransform)
    const max = c.maxTextureDimension2D ?? 8192
    if (
      capacity > 1 << 20 ||
      Math.max(orderWidth, orderHeight(capacity), curves ? 4 * outputs.length : 0) > max ||
      (c.maxSampledTexturesPerShaderStage ?? 16) < 1 + Number(curves) + size
    )
      return host('Variable lifetime index exceeds device texture limits')
    extra.orderBytes = 16 * orderWidth * orderHeight(capacity)
    if (curves) extra.transformBytes = 16 * 17 * 4 * outputs.length
  }
  if (wake)
    return Object.freeze({
      path: 'compute',
      kind: 'analytic',
      birthBytes,
      stateBytes,
      ...extra,
      historyBytes: wakeHistoryLength * 16,
      reason: 'Sample the shared world anchor history at each particle phase',
    })
  return Object.freeze({
    path: 'compute',
    kind: persistent ? 'persistent' : 'analytic',
    birthBytes,
    stateBytes,
    ...extra,
    reason: persistent
      ? 'Fixed-step GPU checkpoints shared by outputs'
      : 'Launch and age determine the shared pose',
  })
}
