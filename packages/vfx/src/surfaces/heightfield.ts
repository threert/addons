import { check, child } from '../error.ts'
import { point, scalar, vec } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import type { SurfacePoint } from './types.ts'
import { clamp, plain, random, unit, type Geometry } from './geometry.ts'

function dimension(value: unknown, path: string): asserts value is number {
  check(
    typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 0xffffffff,
    path,
    'expected at least two grid vertices',
  )
}

// y(t) - height(x(t),z(t)) is quadratic within a bilinear cell. Only the
// minus root has negative derivative. Rationalize it when b < 0 to keep
// small time-of-impact values even when the other root is very far away.
function entering(a: number, b: number, c: number) {
  if (a === 0) return b < 0 ? -c / b : Infinity
  const discriminant = b * b - 4 * a * c
  if (discriminant <= 0) return Infinity
  const root = Math.sqrt(discriminant)
  return b < 0 ? (2 * c) / (root - b) : (-b - root) / (2 * a)
}

export function heightfield(input: unknown, path: string): Geometry {
  plain(input, path, ['kind', 'origin', 'spacing', 'width', 'depth', 'heights'])
  const origin = point(input.origin, path + '/origin'),
    [ox, oy, oz] = origin
  const { spacing, width: columns, depth, heights: source } = input
  dimension(columns, path + '/width')
  const width = columns
  dimension(depth, path + '/depth')
  const nx = width - 1,
    nz = depth - 1
  check(Array.isArray(spacing) && spacing.length === 2, path + '/spacing', 'expected X and Z grid spacing')
  for (let i = 0; i < 2; i++) {
    const p = child(path + '/spacing', i)
    scalar(spacing[i], p)
    const s = spacing[i],
      start = origin[i * 2],
      end = start + s * (i === 0 ? nx : nz)
    check(
      Math.fround(s) > 0 && start + s > start && end - s < end && Number.isFinite(Math.fround(end)),
      p,
      'expected positive spacing within world coordinate precision',
    )
  }
  const sx: number = spacing[0],
    sz: number = spacing[1]
  const xmax = ox + nx * sx,
    zmax = oz + nz * sz
  check(
    Array.isArray(source) && source.length === width * depth,
    path + '/heights',
    'expected width × depth heights',
  )
  const heights: number[] = []
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < source.length; i++) {
    const h = source[i]
    if (typeof h !== 'number' || !Number.isFinite(Math.fround(h)) || !Number.isFinite(Math.fround(oy + h)))
      check(false, child(path + '/heights', i), 'expected a finite world height')
    heights.push(h)
    low = Math.min(low, oy + h)
    high = Math.max(high, oy + h)
  }
  const definition = Object.freeze({
    kind: 'heightfield',
    origin,
    spacing: Object.freeze([sx, sz] as const),
    width,
    depth,
    heights: Object.freeze(heights),
  })

  // Use exactly the same arithmetic for queries and sweep endpoints. A point
  // emitted on a face must still be on it on the following short simulation step.
  function elevation(k: number, u: number, v: number) {
    const a = (1 - u) * heights[k] + u * heights[k + 1]
    const b = (1 - u) * heights[k + width] + u * heights[k + width + 1]
    return oy + ((1 - v) * a + v * b)
  }
  function location(i: number, j: number, u: number, v: number, x: number, z: number): SurfacePoint {
    const k = i + j * width,
      h00 = heights[k],
      h10 = heights[k + 1],
      h01 = heights[k + width],
      h11 = heights[k + width + 1]
    const dx = ((1 - v) * (h10 - h00) + v * (h11 - h01)) / sx
    const dz = ((1 - u) * (h01 - h00) + u * (h11 - h10)) / sz
    return Object.freeze({ position: vec(x, elevation(k, u, v), z), normal: unit(-dx, 1, -dz) })
  }
  // A coordinate computed as origin + i * spacing should stay on that exact
  // grid line even if division by a decimal spacing rounds a fraction upward.
  function grid(x: number, origin: number, spacing: number) {
    const value = (x - origin) / spacing,
      index = Math.round(value)
    return origin + index * spacing === x ? index : value
  }
  function inside(x: number, z: number) {
    const u = clamp(grid(x, ox, sx), nx),
      v = clamp(grid(z, oz, sz), nz)
    const i = Math.min(nx - 1, Math.floor(u)),
      j = Math.min(nz - 1, Math.floor(v))
    return location(i, j, u - i, v - j, x, z)
  }

  function sweep(from: Vec3, to: Vec3) {
    if (Math.min(from[1], to[1]) > high || Math.max(from[1], to[1]) < low) return
    const x0 = grid(from[0], ox, sx),
      z0 = grid(from[2], oz, sz)
    const x1 = grid(to[0], ox, sx),
      z1 = grid(to[2], oz, sz)
    const vx = x1 - x0,
      vy = to[1] - from[1],
      vz = z1 - z0
    let begin = 0,
      exit = 1
    function clip(start: number, speed: number, extent: number) {
      if (speed === 0) return start >= 0 && start <= extent
      const t0 = -start / speed,
        t1 = (extent - start) / speed
      begin = Math.max(begin, Math.min(t0, t1))
      exit = Math.min(exit, Math.max(t0, t1))
      return begin <= exit
    }
    if (!clip(x0, vx, nx) || !clip(z0, vz, nz)) return

    // Traverse only the crossed grid cells, in increasing time order. There
    // is no distance threshold or fixed substep count that can miss a ridge.
    const ix = Math.sign(vx),
      iz = Math.sign(vz)
    const first = (x: number, dir: number, n: number) =>
      clamp(dir < 0 ? Math.ceil(x) - 1 : Math.floor(x), n - 1)
    let i = first(x0 + vx * begin, ix, nx),
      j = first(z0 + vz * begin, iz, nz)
    while (i >= 0 && i < nx && j >= 0 && j < nz) {
      const tx = ix === 0 ? Infinity : (i + (ix > 0 ? 1 : 0) - x0) / vx
      const tz = iz === 0 ? Infinity : (j + (iz > 0 ? 1 : 0) - z0) / vz
      const end = Math.max(begin, Math.min(exit, tx, tz))
      const k = i + j * width,
        h = heights[k],
        b = heights[k + 1] - h,
        c = heights[k + width] - h
      const d = heights[k + width + 1] - heights[k + width] - b
      const u = clamp(x0 + vx * begin - i),
        v = clamp(z0 + vz * begin - j)
      const gap = from[1] + vy * begin - elevation(k, u, v)
      const slope = vy - (b + d * v) * vx - (c + d * u) * vz,
        curve = -d * vx * vz
      let dt = entering(curve, slope, gap)
      if (
        end === 1 &&
        slope + 2 * curve * (end - begin) < 0 &&
        to[1] === elevation(k, clamp(x1 - i), clamp(z1 - j))
      )
        dt = end - begin
      const tolerance = 8 * Number.EPSILON * end
      if (dt >= -tolerance && dt <= end - begin + tolerance) {
        const step = clamp(dt, end - begin),
          s = clamp(u + vx * step),
          t = clamp(v + vz * step)
        const hit = location(i, j, s, t, ox + (i + s) * sx, oz + (j + t) * sz)
        return Object.freeze({ ...hit, fraction: begin + step })
      }
      if (end === exit) return
      if (tx <= tz) i += ix
      if (tz <= tx) j += iz
      begin = end
    }
  }
  return {
    definition,
    sweep,
    height(x, z) {
      return x < ox || x > xmax || z < oz || z > zmax ? undefined : inside(x, z)
    },
    sample(seed) {
      return inside(ox + random(seed, 0) * nx * sx, oz + random(seed, 1) * nz * sz)
    },
  }
}
