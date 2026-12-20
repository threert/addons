import { vec } from '../data/values.ts'
import { check, child } from '../error.ts'
import type { Vec3 } from '../types.ts'
import { dot, frame, transport, unit, X, type Basis } from './frame.ts'
import { clamped, join } from './spline.ts'
import { transformPoint, worldTransform } from './transform.ts'
import type { PathDefinition, PathPoint, PathSampler, WorldTransform } from './types.ts'
import { validatePath } from './validate.ts'

const delta = (a: Vec3, b: Vec3): Vec3 => [b[0] - a[0], b[1] - a[1], b[2] - a[2]]

function line(from: Vec3, to: Vec3, up?: Vec3, prior?: Basis): PathSampler {
  const d = delta(from, to),
    length = Math.hypot(...d)
  const basis = transport(length ? unit(d, length) : (prior?.tangent ?? X), prior, up)
  function sample(t: number, offset?: Vec3) {
    t = clamped(t, 1, '/t')
    const p = t === 0 ? from : t === 1 ? to : vec(from[0] + t * d[0], from[1] + t * d[1], from[2] + t * d[2])
    return frame(basis, p, t, t * length, offset)
  }
  function sampleDistance(m: number, offset?: Vec3) {
    m = clamped(m, length, '/distance')
    return sample(length ? m / length : 0, offset)
  }
  return Object.freeze({ from, to, length, sample, sampleDistance })
}

interface Knot {
  t: number
  distance: number
  basis: Basis
}
export const maxCurveKnots = 256
interface CurveTable {
  readonly edges: readonly [Vec3, Vec3, Vec3]
  readonly span: number
  readonly knots: readonly Knot[]
}
// Device adapters reuse the host's adaptive integration grid and frames.
// Keep the private table separate from the public sampling interface.
const curves = new WeakMap<PathSampler, CurveTable>()
export function curveTable(path: PathSampler) {
  return curves.get(path)
}

function cubic(
  from: Vec3,
  p: Vec3,
  q: Vec3,
  to: Vec3,
  arcLength = false,
  up?: Vec3,
  prior?: Basis,
): PathSampler {
  const first = delta(from, p),
    middle = delta(p, q),
    end = delta(q, to)
  const span = Math.max(Math.hypot(...first), Math.hypot(...middle), Math.hypot(...end))
  if (!span) return line(from, to, up, prior)
  // Integrate in units of the longest control polygon edge. Tiny world
  // scales must not collapse a curve when computing the squared speed.
  const relative = (d: Vec3): Vec3 => [d[0] / span, d[1] / span, d[2] / span]
  const a = relative(first),
    b = relative(middle),
    c = relative(end)
  function position(t: number) {
    if (t === 0) return from
    if (t === 1) return to
    const u = 1 - t,
      h = u * u * u,
      i = 3 * u * u * t,
      j = 3 * u * t * t,
      k = t * t * t
    return vec(
      h * from[0] + i * p[0] + j * q[0] + k * to[0],
      h * from[1] + i * p[1] + j * q[1] + k * to[1],
      h * from[2] + i * p[2] + j * q[2] + k * to[2],
    )
  }
  function tangent(t: number) {
    const u = 1 - t,
      i = u * u,
      j = 2 * t * u,
      k = t * t
    let d: Vec3 = [
      i * a[0] + j * b[0] + k * c[0],
      i * a[1] + j * b[1] + k * c[1],
      i * a[2] + j * b[2] + k * c[2],
    ]
    const size = Math.hypot(...d)
    if (size > 1e-13) return unit(d, size)
    // Zero speed at an endpoint or cusp. Use the first non-zero derivative,
    // looking forward except at the very end where only the left limit exists.
    const next = (n: number) => (u * (b[n] - a[n]) + t * (c[n] - b[n])) * (t === 1 ? -1 : 1)
    d = [next(0), next(1), next(2)]
    if (Math.hypot(...d) > 1e-13) return unit(d)
    return unit([a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1], a[2] - 2 * b[2] + c[2]])
  }
  function speed(t: number) {
    const u = 1 - t,
      i = u * u,
      j = 2 * t * u,
      k = t * t
    const x = i * a[0] + j * b[0] + k * c[0],
      y = i * a[1] + j * b[1] + k * c[1],
      z = i * a[2] + j * b[2] + k * c[2]
    return 3 * Math.sqrt(x * x + y * y + z * z)
  }
  // Five-point Gauss-Legendre integration on one small interval.
  function integral(lo: number, hi: number) {
    const mid = (lo + hi) * 0.5,
      r = (hi - lo) * 0.5,
      x = 0.5384693101056831 * r,
      y = 0.906179845938664 * r
    return (
      r *
      (0.5688888888888889 * speed(mid) +
        0.4786286704993665 * (speed(mid - x) + speed(mid + x)) +
        0.2369268850561891 * (speed(mid - y) + speed(mid + y)))
    )
  }

  // Split at zeros and extrema of velocity along the control polygon edges.
  // This catches short reversals and keeps the grid invariant under rotations.
  const cuts = Array.from({ length: 32 }, (_, i) => (i + 1) / 32)
  function cut(t: number) {
    if (t > 0 && t < 1) cuts.push(t)
  }
  for (const axis of [a, b, c]) {
    const C = dot(a, axis),
      mid = dot(b, axis)
    const A = C - 2 * mid + dot(c, axis),
      B = mid - C
    if (!A) {
      if (B) cut(-C / (2 * B))
      continue
    }
    cut(-B / A)
    const discriminant = B * B - A * C
    if (discriminant <= 0) continue
    const r = -B - (B < 0 ? -1 : 1) * Math.sqrt(discriminant)
    cut(r / A)
    cut(C / r)
  }
  cuts.sort((a, b) => a - b)
  let last: Knot = { t: 0, distance: 0, basis: transport(tangent(0), prior, up) }
  const knots = [last]
  let remaining = maxCurveKnots - cuts.length - 1
  function append(t: number, direction: Vec3, depth: number) {
    if (t === last.t) return
    const mid = (last.t + t) * 0.5
    if (remaining && depth < 16 && dot(last.basis.tangent, direction) < 0.996) {
      remaining--
      append(mid, tangent(mid), depth + 1)
      append(t, direction, depth + 1)
      return
    }
    last = { t, distance: last.distance + integral(last.t, t), basis: transport(direction, last.basis) }
    knots.push(last)
  }
  for (const t of cuts) append(t, tangent(t), 0)
  const length = last.distance * span

  function locate(key: 't' | 'distance', value: number) {
    let lo = 0,
      hi = knots.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (knots[mid][key] <= value) lo = mid
      else hi = mid
    }
    return lo
  }
  function evaluate(left: Knot, t: number, distance: number, offset?: Vec3) {
    const basis = t === left.t ? left.basis : transport(tangent(t), left.basis)
    return frame(basis, position(t), t, distance, offset)
  }
  function seek(s: number, m: number, offset?: Vec3) {
    if (s >= last.distance) return evaluate(last, 1, length, offset)
    const n = locate('distance', s),
      left = knots[n],
      right = knots[n + 1]
    // Roundoff in a cumulative sum must not pick the incoming side of a cusp.
    const tolerance = 8 * Number.EPSILON * s
    if (s - left.distance <= tolerance) return evaluate(left, left.t, m, offset)
    if (right.distance - s <= tolerance) return evaluate(right, right.t, m, offset)
    let lo = left.t,
      hi = right.t
    let fraction = (s - left.distance) / (right.distance - left.distance)
    if (lo === 0 && !dot(a, a)) fraction = dot(b, b) ? Math.sqrt(fraction) : Math.cbrt(fraction)
    let t = lo + (hi - lo) * fraction
    // Bracket Newton steps so near-zero speed cannot skip to another branch.
    for (let step = 0; step < 30; step++) {
      const error = left.distance + integral(left.t, t) - s
      if (Math.abs(error) <= s * 1e-13) break
      if (error > 0) hi = t
      else lo = t
      const next = t - error / speed(t)
      t = next > lo && next < hi ? next : (lo + hi) * 0.5
    }
    return evaluate(left, t, m, offset)
  }
  function sampleDistance(m: number, offset?: Vec3) {
    m = clamped(m, length, '/distance')
    return seek(m === length ? last.distance : m / span, m, offset)
  }
  function sample(t: number, offset?: Vec3) {
    t = clamped(t, 1, '/t')
    if (arcLength) return seek(t * last.distance, t * length, offset)
    if (t === 1) return evaluate(last, 1, length, offset)
    const left = knots[locate('t', t)]
    return evaluate(left, t, (left.distance + integral(left.t, t)) * span, offset)
  }
  const path = Object.freeze({ from, to, length, sample, sampleDistance })
  curves.set(path, { edges: [a, b, c], span, knots })
  return path
}

const shapes = new WeakMap<PathSampler, { values: number[]; angle: number }>()
function spline(
  spec: Extract<PathDefinition, { kind: 'spline' }>,
  from: Vec3,
  resolve: (p: PathPoint) => Vec3,
  previous?: PathSampler,
) {
  // Compare resolved values, including control handles. A constant or paused
  // path can reuse its integration tables even with mutable host objects.
  const { closed = false, arcLength = false, up } = spec
  const values = [Number(closed), Number(arcLength), ...(up ?? [0, 1, 0]), ...from]
  const curves = spec.segments.map(s => {
    const to = resolve(s.to),
      a = s.controls && resolve(s.controls[0]),
      b = s.controls && resolve(s.controls[1])
    if (a && b) values.push(3, ...a, ...b, ...to)
    else values.push(1, ...to)
    return { to, a, b }
  })
  const saved = previous && shapes.get(previous)
  if (
    previous &&
    saved &&
    saved.values.length === values.length &&
    values.every((v, i) => v === saved.values[i])
  )
    return previous
  const parts: PathSampler[] = []
  let start = from,
    prior = previous?.sample(0)
  function append(span: PathSampler) {
    start = span.to
    if (!span.length) return
    parts.push(span)
    prior = span.sample(1)
  }
  for (const { to, a, b } of curves) {
    append(a && b ? cubic(start, a, b, to, false, up, prior) : line(start, to, up, prior))
  }
  if (closed) {
    const close = line(start, from, up, prior)
    // A generated loop can miss its start by a few ulps (e.g. sin(2*pi)).
    // Such a gap must not consume a full segment of parameter time. Scale
    // the tolerance to neighbouring spans so tiny, genuine loops survive.
    const size = Math.max(parts[0]?.length ?? 0, parts.at(-1)?.length ?? 0)
    if (close.length > size * 8 * Number.EPSILON) append(close)
  }
  if (!parts.length) parts.push(line(from, from, up, prior))
  const { path, angle } = join(parts, closed, arcLength, saved?.angle ?? 0)
  shapes.set(path, { values, angle })
  return path
}

/** Snapshot live endpoints. Carry only the initial basis and closure roll
 * forward when geometry changes. No sampler retains prior host transforms. */
export function createPath(
  spec: PathDefinition,
  bindings?: ReadonlyMap<string, WorldTransform>,
  previous?: PathSampler,
): PathSampler {
  validatePath(spec)
  function resolve(point: PathPoint): Vec3 {
    if (!('binding' in point)) return vec(...point)
    const value = bindings?.get(point.binding),
      p = child('/bindings', point.binding)
    check(value, p, 'missing world binding')
    const pose = worldTransform(value, p)
    return point.offset ? transformPoint(pose, point.offset) : pose.position
  }
  const from = resolve(spec.from)
  if (spec.kind === 'spline') return spline(spec, from, resolve, previous)
  const to = resolve(spec.to),
    prior = previous?.sample(0)
  return spec.kind === 'line'
    ? line(from, to, spec.up, prior)
    : cubic(from, resolve(spec.controls[0]), resolve(spec.controls[1]), to, spec.arcLength, spec.up, prior)
}
