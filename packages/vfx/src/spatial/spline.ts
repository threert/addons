import { check } from '../error.ts'
import type { Vec3 } from '../types.ts'
import { dot, frame, roll, transport, type Basis } from './frame.ts'
import type { PathFrame, PathSampler } from './types.ts'

export function clamped(value: number, limit: number, p: string) {
  check(Number.isFinite(value), p, 'expected a finite number')
  return Math.max(0, Math.min(limit, value))
}

// Parallel transport on a spatial loop can turn the cross section even
// when the tangents match. Spread the remaining roll by physical distance.
function correction(first: Basis, end: Basis, previous: number) {
  const angle = Math.atan2(-dot(first.binormal, end.normal), dot(first.normal, end.normal))
  const turn = 2 * Math.PI
  return angle + turn * Math.round((previous - angle) / turn)
}

/** Join already transported spans. The sampler holds only this tick's curves. */
export function join(parts: PathSampler[], closed: boolean, arcLength: boolean, previousRoll: number) {
  const count = parts.length,
    first = parts[0].sample(0),
    last = parts[count - 1].sample(1)
  const { from } = parts[0],
    to = closed ? from : parts[count - 1].to
  const distances = [0]
  for (const part of parts) distances.push(distances.at(-1)! + part.length)
  const length = distances[count],
    seam = closed ? transport(first.tangent, last) : last
  const angle = closed && length ? correction(first, seam, previousRoll) : 0
  // A complete turn can finish at -q. Match the physical axes exactly but
  // keep the quaternion in the hemisphere approached by the final segment.
  const finish = closed ? { ...first, rotation: roll(seam, angle).rotation } : last
  const section = (f: PathFrame, t: number, m: number, offset?: Vec3) =>
    frame(angle ? roll(f, angle * (m / length)) : f, f.position, t, m, offset)
  // At a corner use the outgoing tangent. A closed path ends with exactly
  // its initial frame, including when an implicit line closes the loop.
  const end = (offset?: Vec3) => frame(finish, to, 1, length, offset)
  function sampleDistance(m: number, offset?: Vec3): PathFrame {
    m = clamped(m, length, '/distance')
    if (m === 0) return frame(first, from, 0, 0, offset)
    if (m === length) return end(offset)
    let i = 0,
      hi = count
    while (i + 1 < hi) {
      const mid = (i + hi) >>> 1
      if (distances[mid] <= m) i = mid
      else hi = mid
    }
    // Inverting a normalized arc fraction can round one ulp below a knot.
    if (hi < count && distances[hi] - m <= 8 * Number.EPSILON * m) i = hi
    const f = parts[i].sampleDistance(Math.max(0, m - distances[i]))
    return section(f, (i + f.t) / count, m, offset)
  }
  function sample(t: number, offset?: Vec3): PathFrame {
    t = clamped(t, 1, '/t')
    if (t === 1) return end(offset)
    if (arcLength && length) return sampleDistance(t * length, offset)
    let scaled = t * count
    const knot = Math.round(scaled)
    if (knot < count && Math.abs(knot - scaled) <= 4 * Number.EPSILON * scaled) scaled = knot
    const i = Math.min(count - 1, Math.floor(scaled))
    const f = parts[i].sample(scaled - i)
    return section(f, t, distances[i] + f.distance, offset)
  }
  const path: PathSampler = Object.freeze({
    from,
    to,
    length,
    closed,
    segmentDistances: Object.freeze(distances),
    sample,
    sampleDistance,
  })
  // During a collapse there is no arc over which to apply roll. Keep its
  // unwrapped value so reopening a loop across +/-pi does not flip its middle.
  return { path, angle: closed && !length ? previousRoll : angle }
}
