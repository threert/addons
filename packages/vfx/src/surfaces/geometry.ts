import { check } from '../error.ts'
import { record, type Dict } from '../source.ts'
import { point, scalar, vec } from '../data/values.ts'
import { mix } from '../model.ts'
import type { Vec3 } from '../types.ts'
import type { DistanceSample, SurfaceGeometry, SurfaceHit, SurfacePoint } from './types.ts'

export interface Geometry {
  readonly definition: SurfaceGeometry
  distance?(position: Vec3): DistanceSample | undefined
  height(x: number, z: number): SurfacePoint | undefined
  sample(seed: number): SurfacePoint
  sweep(from: Vec3, to: Vec3): SurfaceHit | undefined
}

export function plain(value: unknown, path: string, keys?: readonly string[]): asserts value is Dict {
  record(value, path, keys)
  const proto = Object.getPrototypeOf(value)
  check(proto === null || proto === Object.prototype, path, 'expected a plain object')
}

export const random = (seed: number, stream: number) => (mix(seed, stream) + 0.5) / 4294967296
export const clamp = (value: number, limit = 1) => Math.max(0, Math.min(limit, value))
/** Allow the subtraction error of two world positions at the exact speed limit. */
export function jumps(a: Vec3, b: Vec3, maxDistance: number) {
  if (!Number.isFinite(maxDistance)) return false
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  if (distance <= maxDistance) return false
  let scale = 0
  for (let k = 0; k < 3; k++) if (a[k] !== b[k]) scale = Math.max(scale, Math.abs(a[k]), Math.abs(b[k]))
  return distance > maxDistance + 8 * Number.EPSILON * scale
}
export const unit = (x: number, y: number, z: number, magnitude = Math.hypot(x, y, z)): Vec3 =>
  vec(x / magnitude + 0, y / magnitude + 0, z / magnitude + 0)

export function direction(input: unknown, path: string): Vec3 {
  const v = point(input, path),
    length = Math.hypot(...v)
  check(Math.fround(length) > 0, path, 'expected a nonzero normal')
  return unit(...v, length)
}

export function plane(input: unknown, path: string): Geometry {
  plain(input, path, ['kind', 'origin', 'normal'])
  const origin = 'origin' in input ? point(input.origin, path + '/origin') : vec(0, 0, 0)
  const normal = 'normal' in input ? direction(input.normal, path + '/normal') : vec(0, 1, 0)
  const [nx, ny, nz] = normal,
    [ox, oy, oz] = origin
  function distance(v: Vec3) {
    const x = nx * (v[0] - ox),
      y = ny * (v[1] - oy),
      z = nz * (v[2] - oz),
      sum = x + y + z
    const error =
      Math.abs(x) + Math.abs(y) + Math.abs(z) + Math.abs(nx * ox) + Math.abs(ny * oy) + Math.abs(nz * oz)
    return Math.abs(sum) <= 4 * Number.EPSILON * error ? 0 : sum
  }
  const anchor = Object.freeze({ position: origin, normal })
  return {
    definition: Object.freeze({ kind: 'plane', origin, normal }),
    sample: () => anchor,
    distance: v => Object.freeze({ distance: distance(v), normal }),
    height(x, z) {
      if (ny === 0) return undefined
      const y = oy - ((x - ox) * nx + (z - oz) * nz) / ny
      scalar(y, path)
      return Object.freeze({ position: vec(x, y, z), normal })
    },
    sweep(from, to) {
      const a = distance(from),
        b = distance(to)
      if (a < 0 || b > 0 || a <= b) return undefined
      const fraction = a / (a - b)
      // Interpolate from the closer endpoint for better precision near the segment ends.
      const k = (i: number) =>
        fraction <= 0.5 ? from[i] + fraction * (to[i] - from[i]) : to[i] + (b / (b - a)) * (from[i] - to[i])
      // Reconstruct the best-conditioned coordinate on the plane. This
      // avoids leaving a fast particle slightly below the next sweep origin.
      let x = k(0),
        y = k(1),
        z = k(2)
      if (Math.abs(ny) >= Math.abs(nx) && Math.abs(ny) >= Math.abs(nz))
        y = oy - ((x - ox) * nx + (z - oz) * nz) / ny
      else if (Math.abs(nx) >= Math.abs(nz)) x = ox - ((y - oy) * ny + (z - oz) * nz) / nx
      else z = oz - ((x - ox) * nx + (y - oy) * ny) / nz
      return Object.freeze({ fraction, position: vec(x, y, z), normal })
    },
  }
}
