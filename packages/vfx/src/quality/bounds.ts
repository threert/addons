import type { EmitterProfile } from '../model.ts'

export interface MotionHull {
  /** Maximum distance from the emitter origin, before applying the play pose. */
  readonly radius: number
  /** Maximum local speed, including the orbital component of a streak. */
  readonly speed: number
}

type EvaluateHull = (age: number, step: number) => MotionHull | undefined

/** Bound every birth, seed and age up to the requested age in createMotion().
 * The caller adds render extent, material displacement and the play transform.
 * Data-driven offsets require a separate bound or the precise per-particle path. */
export function motionHull(profile: EmitterProfile): EvaluateHull {
  const { shape, position, velocity: flow, speed, gravity, limit, noise } = profile.motion
  // A limiter feeds the post-orbit velocity back into the next step. Neither
  // this recurrence nor noise is approximated with an empirical safety factor.
  if (limit || noise) return () => undefined

  const [x, y, z] = flow?.center ?? [0, 0, 0]
  const [a, b, c] = shape.kind === 'point' ? [0, 0, 0] : shape.offset
  let start = Math.hypot(a - x, b - y, c - z)
  if (shape.kind === 'box') start += 0.5 * Math.hypot(...shape.scale)
  else if (shape.kind !== 'point') {
    const [sx, sy, sz] = shape.scale
    // Circle and cone births lie on the local XY plane before rotation.
    start += shape.radius * Math.max(Math.abs(sx), Math.abs(sy), shape.kind === 'sphere' ? Math.abs(sz) : 0)
  }
  const offset = Math.hypot(...position) + Math.hypot(x, y, z)
  const launch = Math.max(Math.abs(speed[0]), Math.abs(speed[1]))
  const m = flow ? Math.abs(flow.multiplier) : 1
  const linear = flow ? Math.hypot(...flow.linear) + Math.abs(flow.radial) : 0
  const g = Math.hypot(...gravity)
  const sweep = profile.motion.sweep
  if (sweep) {
    // A repeat can already be near the end at age zero. Enclose all phases,
    // including the analytic velocity that contributes to stretched sprites.
    const life = profile.lifetime
    const periods = sweep.cycle?.period ?? (typeof life === 'number' ? [life, life] : life)
    const t = Math.fround(Math.round(periods[1] * 1e6)) * 1e-6
    const rate = 1e6 / Math.fround(Math.round(periods[0] * 1e6)),
      delta = launch * t
    let radial = start + delta,
      travel = launch
    // Wake spread expands from .25 to 1 over a cycle. The renderer
    // separately includes the sampled world-space anchor extent.
    if (sweep.kind === 'wake') travel += 0.75 * start * rate
    if (sweep.kind === 'stream') {
      const scale = 1 + Math.max(0, sweep.expand)
      const turns = 2 * Math.PI * Math.abs(sweep.turns)
      radial += start * (scale - 1) + sweep.length
      travel += rate * (start * (Math.abs(sweep.expand) + scale * turns) + sweep.length)
    }
    if (sweep.kind === 'converge') {
      // d(theta)/du is bounded by 2 * 1.4 times the full turn angle.
      travel += rate * radial * (sweep.power + 2.8 * 2 * Math.PI * Math.abs(sweep.turns))
    }
    const wobble = Math.sqrt(3) * sweep.wobble
    const radius = (offset + radial + 0.5 * g * t * t + wobble) * (1 + 1e-5)
    const maxSpeed = (travel + g * t + wobble * (rate + 7.1)) * (1 + 1e-5)
    const hull =
      Number.isFinite(Math.fround(radius)) && Number.isFinite(Math.fround(maxSpeed))
        ? { radius, speed: maxSpeed }
        : undefined
    return (age, step) => (age >= 0 && step >= 0 && Number.isFinite(age + step) ? hull : undefined)
  }
  const omega = flow
    ? m * (Math.abs(flow.orbital[0]) + Math.abs(flow.orbital[1]) + Math.abs(flow.orbital[2]))
    : 0

  let lastAge = -1,
    lastStep = -1,
    previous: MotionHull | undefined
  return (age, step) => {
    if (age === lastAge && step === lastStep) return previous
    if (!Number.isFinite(age) || age < 0 || !Number.isFinite(step) || step < 0) return
    // A seek uses ceil(float32(time)/float32(.03)) equal intervals. Round
    // outward here. Preserve the motion sampler's integration limit failures.
    const h = step || 0.031
    if (age / (step || 0.029) > 999998) return
    const end = age + h
    const drive = m * (launch + linear + g * end)
    // Relative to the orbital centre a partially integrated turn is
    // (1-t)*p + t*R(p). The norm cannot increase under this convex blend.
    // Only the non-orbital terms can grow the radius, for at most age seconds.
    const relative = start + age * drive
    // The chord travelled per second by consecutive Euler rotations is at
    // most the sum of absolute angular speeds times the orbital radius.
    // A shortened first step can amplify subtraction error in (R(p)-p)/dt.
    // In seek mode very short intervals are single steps with age >= 1 us,
    // otherwise each unshortened interval is at least 10 ms. The sampler
    // snaps phases within 1e-9 of a boundary to the whole step.
    const epsilon = 64 * Number.EPSILON
    const cancellation = flow ? (epsilon * (relative + offset)) / ((step || 0.01) * 1e-9) : 0
    const velocity = drive + omega * relative + cancellation
    // Allow accumulation across up to a million normalised quaternion turns,
    // plus cancellation in the closed-form gravity weight near a birth.
    const radius = (offset + relative + epsilon * g * end * end) * (1 + 1e-6)
    const maxSpeed = velocity * (1 + 1e-6)
    if (!Number.isFinite(Math.fround(radius)) || !Number.isFinite(Math.fround(maxSpeed))) return
    lastAge = age
    lastStep = step
    return (previous = { radius, speed: maxSpeed })
  }
}
