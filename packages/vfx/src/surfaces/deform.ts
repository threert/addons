import type { Vec3 } from '../types.ts'
import { vec, vector } from '../data/values.ts'
import { check } from '../error.ts'
import { dot, unit } from '../spatial/frame.ts'
import { clamp, jumps } from './geometry.ts'
import { createTree, cross } from './tree.ts'
import type { MeshSurface, MovingSurfaceHit, SurfaceInterval } from './types.ts'

const origin: Vec3 = [0, 0, 0]
const add = (a: Vec3, b: Vec3, t = 1): Vec3 => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t]
const diff = (a: Vec3, b: Vec3) => add(a, b, -1)
const tolerance = 64 * Number.EPSILON

/** Isolate all roots on the monotone portions of a cubic. A particle can
 * cross a folding triangle twice with the same sign at both endpoints. */
function roots(c0: number, c1: number, c2: number, c3: number): number[] {
  if (c3 === 0 && c2 === 0) {
    if (c1 === 0) return []
    const t = -c0 / c1
    return t >= -tolerance && t <= 1 + tolerance ? [clamp(t)] : []
  }
  const cuts = [0, 1]
  function cut(x: number) {
    if (x > 0 && x < 1) cuts.push(x)
  }
  const a = 3 * c3,
    b = 2 * c2,
    discriminant = b * b - 4 * a * c1
  if (a === 0) cut(-c1 / b)
  else if (discriminant > 0) {
    const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant))
    cut(q / a)
    cut(c1 / q)
  }
  cuts.sort((a, b) => a - b)
  const value = (x: number) => ((c3 * x + c2) * x + c1) * x + c0
  const epsilon = tolerance * (Math.abs(c0) + Math.abs(c1) + Math.abs(c2) + Math.abs(c3))
  const result: number[] = []
  if (Math.abs(c0) <= epsilon) result.push(0)
  for (let i = 1; i < cuts.length; i++) {
    let lo = cuts[i - 1],
      hi = cuts[i]
    const f = value(lo),
      g = value(hi)
    if (f === 0 || g === 0 || f > 0 === g > 0) continue
    for (let j = 0; j < 54; j++) {
      const m = (lo + hi) * 0.5,
        h = value(m)
      if (h === 0) {
        lo = hi = m
        break
      }
      if (f > 0 === h > 0) lo = m
      else hi = m
    }
    result.push((lo + hi) * 0.5)
  }
  if (Math.abs(value(1)) <= epsilon) result.push(1)
  return result
}

export function deform(
  a: MeshSurface,
  b: MeshSurface,
  dt: number,
  maxDistance: number,
  path: string,
): SurfaceInterval {
  check(
    a.positions.length === b.positions.length,
    path + '/positions',
    'expected the same vertex count at both times',
  )
  check(
    a.indices?.length === b.indices?.length && (!a.indices || a.indices.every((v, i) => v === b.indices![i])),
    path + '/indices',
    'expected stable triangle indices at both times',
  )
  const count = (a.indices ?? a.positions).length / 3
  const read = (i: number) => a.indices?.[i] ?? i
  const before = (i: number) => a.positions[read(i)]
  const after = (i: number) => b.positions[read(i)]
  const delta = (i: number) => diff(after(i), before(i))
  const pose = (i: number, t: number) =>
    t === 0 ? before(i) : t === 1 ? after(i) : add(before(i), delta(i), t)
  const discontinuous =
    Number.isFinite(maxDistance) && a.positions.some((v, i) => jumps(v, b.positions[i], maxDistance))
  let tree: ReturnType<typeof createTree> | undefined
  function blend(fn: (i: number) => Vec3, i: number, w: Vec3, scale = 1): Vec3 {
    const u = fn(i),
      v = fn(i + 1),
      z = fn(i + 2)
    const component = (k: number) => (u[k] * w[0] + v[k] * w[1] + z[k] * w[2]) * scale
    return vec(component(0), component(1), component(2))
  }
  function velocity(i: number, w: Vec3) {
    const v = blend(delta, i, w, 1 / dt)
    vector(v, path + '/positions')
    return v
  }
  return {
    discontinuous,
    follow(point, _start, end = 1) {
      const { triangle, weights, side } = point
      check(
        triangle !== undefined &&
          Number.isInteger(triangle) &&
          triangle >= 0 &&
          triangle < count &&
          weights &&
          (side === 1 || side === -1),
        path,
        'expected a contact on this mesh',
      )
      vector(weights, path + '/weights')
      check(
        weights.every(x => x >= 0) && Math.abs(weights[0] + weights[1] + weights[2] - 1) < 1e-10,
        path + '/weights',
        'expected barycentric weights',
      )
      const i = 3 * triangle
      const vertex = end === 1 ? after : (index: number) => pose(index, end)
      const n = cross(vertex(i), vertex(i + 1), vertex(i + 2))
      const length = Math.hypot(...n)
      if (!length) return
      return Object.freeze({
        triangle,
        weights,
        side,
        normal: unit(n, length * side),
        position: blend(vertex, i, weights),
        surfaceVelocity: velocity(i, weights),
      })
    },
    sweep(from, to, start = 0) {
      tree ??= createTree(count, before, after)
      let best: MovingSurfaceHit | undefined
      const ray = diff(to, from)
      tree.candidates(from, to, triangle => {
        const i = triangle * 3
        // P-A, B-A and C-A are linear in time. Their scalar triple product
        // vanishes at coplanarity. Test containment at each crossing.
        const v = pose(i, start),
          e = diff(pose(i + 1, start), v),
          f = diff(pose(i + 2, start), v),
          q = diff(from, v)
        const u = after(i),
          de = diff(diff(after(i + 1), u), e),
          df = diff(diff(after(i + 2), u), f),
          dq = diff(diff(to, u), q)
        const n0 = cross(origin, e, f),
          n1 = add(cross(origin, de, f), cross(origin, e, df)),
          n2 = cross(origin, de, df)
        const c0 = dot(q, n0),
          c1 = dot(dq, n0) + dot(q, n1),
          c2 = dot(dq, n1) + dot(q, n2),
          c3 = dot(dq, n2)
        for (const t of roots(c0, c1, c2, c3)) {
          if (
            best &&
            (t > best.fraction + 1e-12 ||
              (Math.abs(t - best.fraction) <= 1e-12 && triangle >= best.triangle!))
          )
            break
          const x = add(e, de, t),
            y = add(f, df, t),
            r = add(q, dq, t)
          const n = cross(origin, x, y),
            square = dot(n, n)
          if (square <= tolerance * tolerance * dot(x, x) * dot(y, y)) continue
          const s = dot(n, cross(origin, r, y)) / square,
            z = dot(n, cross(origin, x, r)) / square
          if (s < -1e-10 || z < -1e-10 || s + z > 1 + 1e-10) continue
          const w1 = clamp(s),
            w2 = clamp(z, 1 - w1)
          const weights = vec(1 - w1 - w2, w1, w2)
          const relative = diff(ray, blend(delta, i, weights, 1 - start))
          const approach = dot(relative, n)
          if (
            Math.abs(approach) <= tolerance * Math.sqrt(square * dot(relative, relative)) ||
            (t <= tolerance && approach > 0)
          )
            continue
          const side = approach > 0 ? -1 : 1
          best = Object.freeze({
            triangle,
            weights,
            side,
            normal: unit(n, side * Math.sqrt(square)),
            position: vec(...add(from, ray, t)),
            surfaceVelocity: velocity(i, weights),
            fraction: t,
          })
          break
        }
      })
      return best
    },
  }
}
