import { xSize, type EmitterProfile } from '../model.ts'

export function usesSizeCurve(profile: EmitterProfile) {
  const limit = profile.motion.limit
  return !!(limit?.bySize && limit.drag && (xSize(profile)?.length ?? 0) > 1)
}

/** A scalar limiter commutes with rotation. The GPU can integrate in the root
 * frame, folding constant linear motion into launch velocity. Orbit, variable
 * flow gain and noise need other state, so keep those on the CPU. */
export function supportsState(profile: EmitterProfile): boolean {
  const { limit, velocity, noise, sweep } = profile.motion
  if (!limit || noise || sweep) return false
  if (velocity && (velocity.multiplier !== 1 || velocity.radial !== 0 || velocity.orbital.some(x => x !== 0)))
    return false
  if (limit.bySize && limit.drag) {
    const curve = xSize(profile)
    // A width that collapses after conversion to device precision cannot
    // be replayed safely inside a persistent integrator.
    if (
      curve &&
      (curve.length > 16 ||
        curve.some(
          (key, i) =>
            key.some(v => !Number.isFinite(Math.fround(v))) ||
            (i > 0 && Math.fround(key[0]) <= Math.fround(curve[i - 1][0])),
        ))
    )
      return false
  }
  return true
}
