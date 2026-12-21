import type { CompiledEmitter, EmitterProfile } from '../types.ts'
import type { Motion } from '../motion.ts'
import { outputsOf } from '../renderers/index.ts'
import type { PoolExecutionPlan } from './pool.ts'

/** Authored motion runs in emitter coordinates. Iterative paths retain
 * local position, total and raw velocity. Sweeps also keep both starting
 * vectors, their cycle seeds and presentation clock, plus a wake offset. */
export function motionColumns(profile?: EmitterProfile, path = false) {
  const m = profile?.motion
  if (!m) return 0
  return m.sweep ? 6 + Number(m.sweep.kind === 'wake') : m.velocity || m.limit || m.noise || path ? 3 : 0
}

export const historyWords = 33 * 4

/** Units of 1/1,000,000 of a tick. Reduce the integer clock before
 * multiplying, even for programs running near the u32 tick limit. The
 * scheduler includes a grid boundary within half a microsecond. */
export function launchPhase(startUs: number, hz: number) {
  const phase = ((startUs % 1e6) * hz) % 1e6
  return phase >= 1e6 - 0.5 * hz ? 0 : phase
}

/** A free particle has a deterministic next interval, independent of other
 * rows, host input, contacts and data programs. A sort key or LOD evaluated
 * at the last tick cannot track a changing center. */
export function freeMotion(profile: EmitterProfile, plan: PoolExecutionPlan) {
  const sweep = profile.motion.sweep
  if (
    sweep?.kind === 'wake' ||
    plan.trajectory ||
    plan.skin ||
    plan.depth ||
    plan.sdf ||
    plan.hostPlane ||
    plan.movingSurface ||
    plan.stageWorkgroups ||
    plan.routes ||
    plan.eventCapacity ||
    plan.channelBurst ||
    plan.channels.length ||
    plan.authoredInputs ||
    plan.frameAttributes ||
    profile.meshSelection
  )
    return false
  // Each view applies its pivot, offset, hinge and rotation to the sampled
  // pose. Trail tips share that prediction for free flight but cannot
  // reconstruct a sweep across the repeat seam.
  return outputsOf(profile).every(([, o]) => !o.sort && !(sweep && o.shape.kind === 'trail'))
}

/** Skip motion evaluation when all shapes use a stationary center. */
export function stationaryAppearance(profile: EmitterProfile, plan: PoolExecutionPlan) {
  const m = profile.motion
  return (
    !motionColumns(profile) &&
    !m.speed.some(Boolean) &&
    !m.gravity.some(Boolean) &&
    freeMotion(profile, plan) &&
    outputsOf(profile).every(([, o]) => o.shape.kind === 'sprite' || o.shape.kind === 'mesh')
  )
}

/** Preserve the noise lattice cell and fractional origin across long
 * playback. The integer cell is used only in wrapping u32 hash arithmetic. */
export function noiseOrigin(start: number, scroll: number) {
  const x = start * scroll
  const cell = Math.floor(x) | 0
  const coarse = Math.min(Math.fround(cell), 2147483520)
  return [coarse, cell - coarse + (x - Math.floor(x))] as const
}

export function noiseFactors(n: NonNullable<Motion['noise']>) {
  const gain = n.damping && n.frequency > 0 ? n.strength / n.frequency : n.strength
  return { scale: 1.25 * n.frequency, gain: 1.8 * gain }
}

/** Acceleration in the launch frame, before the motion quaternion. */
export function motionGravity({ gravity: [a, b, c], rotation: r }: Motion) {
  const norm = Math.hypot(...r)
  const [x, y, z, w] = r.map((n, i) => (i === 3 ? n : -n) / norm)
  const u = 2 * (y * c - z * b),
    v = 2 * (z * a - x * c),
    t = 2 * (x * b - y * a)
  return [a + w * u + y * t - z * v, b + w * v + z * u - x * t, c + w * t + x * v - y * u]
}

export function poolMotionIssue(layer: CompiledEmitter, path: string) {
  if (!motionColumns(layer.settings, !!layer.simulation?.path)) return
  if (motionGravity(layer.settings.motion).some(x => !Number.isFinite(Math.fround(x))))
    return { pointer: path + '/settings/motion/gravity', reason: 'local gravity exceeds device precision' }
  const { noise } = layer.settings.motion
  if (!noise) return
  // Authoring checks individual finite floats. The folded frequency and
  // damped amplitude must themselves be representable as shader constants.
  const { scale, gain } = noiseFactors(noise)
  const root = path + '/settings/motion/noise/'
  if (!Number.isFinite(Math.fround(scale)))
    return { pointer: root + 'frequency', reason: 'noise lattice scale exceeds device precision' }
  if (!Number.isFinite(Math.fround(gain)))
    return { pointer: root + 'strength', reason: 'noise amplitude after damping exceeds device precision' }
}
