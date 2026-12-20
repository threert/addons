import { check, child, fail } from '../error.ts'
import { point, scalar, vec } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import { plain, random, unit, clamp, type Geometry } from './geometry.ts'
import { volume } from './volume.ts'

const up = vec(0, 1, 0)
const axis = (k: number, s: number) => vec(k === 0 ? s : 0, k === 1 ? s : 0, k === 2 ? s : 0)
function extent(center: number, r: number, path: string) {
  check(
    Math.fround(r) > 0 &&
      center - r < center &&
      center + r > center &&
      Number.isFinite(Math.fround(Math.abs(center) + r)),
    path,
    'expected a positive extent within world coordinate precision',
  )
}

function sphere(center: Vec3, radius: number): Geometry {
  const [cx, cy, cz] = center
  function margin(x: number, y: number, z: number, r: number) {
    // Project coordinate rounding onto the radial direction. A distant
    // X origin must not enlarge the margin for a vertical cast.
    const scale = Math.max(r, radius)
    return Number.EPSILON * (8 * scale + (Math.abs(cx * x) + Math.abs(cy * y) + Math.abs(cz * z)) / scale)
  }
  function surface(normal: Vec3) {
    const position = vec(cx + radius * normal[0], cy + radius * normal[1], cz + radius * normal[2])
    return Object.freeze({ position, normal })
  }
  return {
    definition: Object.freeze({ kind: 'sdf', shape: 'sphere', center, radius }),
    distance(p) {
      const x = p[0] - cx,
        y = p[1] - cy,
        z = p[2] - cz,
        r = Math.hypot(x, y, z)
      return Object.freeze({ distance: r - radius, normal: r ? unit(x, y, z, r) : up })
    },
    height(x, z) {
      const dx = x - cx,
        dz = z - cz,
        r = Math.hypot(dx, dz)
      if (r > radius) return
      const dy = Math.sqrt((radius - r) * (radius + r))
      return Object.freeze({ position: vec(x, cy + dy, z), normal: unit(dx, dy, dz) })
    },
    sample(seed) {
      const y = 2 * random(seed, 0) - 1,
        angle = random(seed, 1) * 2 * Math.PI,
        r = Math.sqrt(1 - y * y)
      return surface(vec(r * Math.cos(angle), y, r * Math.sin(angle)))
    },
    sweep(from, to) {
      const a = to[0] - from[0],
        b = to[1] - from[1],
        c = to[2] - from[2],
        length = Math.hypot(a, b, c)
      if (!length) return
      const x = from[0] - cx,
        y = from[1] - cy,
        z = from[2] - cz,
        r = Math.hypot(x, y, z)
      const epsilon = margin(x, y, z, r)
      if (r < radius - epsilon) return
      const dx = a / length,
        dy = b / length,
        dz = c / length,
        t = -(x * dx + y * dy + z * dz)
      if (t <= 0) return
      if (r - radius <= epsilon) return Object.freeze({ ...surface(unit(x, y, z, r)), fraction: 0 })
      const ex = to[0] - cx,
        ey = to[1] - cy,
        ez = to[2] - cz,
        along = ex * dx + ey * dy + ez * dz
      if (along < 0) {
        // The segment stops before its closest approach. Comparing local
        // distances avoids turning a long near miss into a rounded t=1 hit.
        const end = Math.hypot(ex, ey, ez),
          error = margin(ex, ey, ez, end)
        if (end - radius > error) return
        if (radius - end <= error) return Object.freeze({ ...surface(unit(ex, ey, ez, end)), fraction: 1 })
      }
      // Use the nearer endpoint to compute perpendicular distance to the ray.
      const nearEnd = Math.abs(along) < t,
        px = nearEnd ? ex : x,
        py = nearEnd ? ey : y,
        pz = nearEnd ? ez : z
      const i = py * dz - pz * dy,
        j = pz * dx - px * dz,
        k = px * dy - py * dx
      const lateral = Math.hypot(i, j, k)
      if (lateral >= radius) return
      const half = Math.sqrt((radius - lateral) * (radius + lateral))
      const entry = ((r - radius) * (r + radius)) / (t + half)
      const n = unit(dy * k - dz * j - dx * half, dz * i - dx * k - dy * half, dx * j - dy * i - dz * half)
      return Object.freeze({ ...surface(n), fraction: clamp(entry / length) })
    },
  }
}

function box(center: Vec3, halfSize: Vec3): Geometry {
  const lo = center.map((c, k) => c - halfSize[k]),
    hi = center.map((c, k) => c + halfSize[k])
  const [x, y, z] = halfSize,
    wx = y * z,
    wy = x * z,
    wz = x * y
  return {
    definition: Object.freeze({ kind: 'sdf', shape: 'box', center, halfSize }),
    distance(p) {
      const q = (k: number) => Math.max(lo[k] - p[k], p[k] - hi[k])
      const a = q(0),
        b = q(1),
        c = q(2),
        max = Math.max(a, b, c)
      const sign = (k: number) => (p[k] < center[k] ? -1 : 1)
      if (max <= 0) {
        const k = max === b ? 1 : max === a ? 0 : 2
        return Object.freeze({ distance: max, normal: axis(k, sign(k)) })
      }
      const normal = unit(Math.max(0, a) * sign(0), Math.max(0, b) * sign(1), Math.max(0, c) * sign(2))
      const distance = Math.hypot(Math.max(0, a), Math.max(0, b), Math.max(0, c))
      return Object.freeze({ distance, normal })
    },
    height(x, z) {
      if (x < lo[0] || x > hi[0] || z < lo[2] || z > hi[2]) return
      return Object.freeze({ position: vec(x, hi[1], z), normal: up })
    },
    sample(seed) {
      const target = random(seed, 0) * (wx + wy + wz),
        face = target < wx ? 0 : target < wx + wy ? 1 : 2
      const sign = random(seed, 1) < 0.5 ? -1 : 1
      const p = (k: number) => center[k] + halfSize[k] * (k === face ? sign : 2 * random(seed, k + 2) - 1)
      return Object.freeze({ position: vec(p(0), p(1), p(2)), normal: axis(face, sign) })
    },
    sweep(from, to) {
      let enter = -Infinity,
        leave = Infinity,
        face = -1,
        sign = 0,
        collapsed = false
      for (let k = 0; k < 3; k++) {
        if (Math.max(from[k], to[k]) < lo[k] || Math.min(from[k], to[k]) > hi[k]) return
        const v = to[k] - from[k]
        if (!v) continue
        const a = (lo[k] - from[k]) / v,
          b = (hi[k] - from[k]) / v,
          near = Math.min(a, b)
        // Opposite faces can round to one time on a very long segment.
        if (a === b) collapsed = true
        if (near > enter) {
          enter = near
          face = k
          sign = v > 0 ? -1 : 1
        }
        leave = Math.min(leave, Math.max(a, b))
        if (enter > leave) return
      }
      if (enter < 0 || enter > 1 || face < 0 || (enter === leave && !collapsed)) return
      function at(k: number) {
        if (k === face) return sign < 0 ? lo[k] : hi[k]
        const value =
          enter <= 0.5 ? from[k] + (to[k] - from[k]) * enter : to[k] + (from[k] - to[k]) * (1 - enter)
        return Math.min(hi[k], Math.max(lo[k], value))
      }
      return Object.freeze({
        position: vec(at(0), at(1), at(2)),
        normal: axis(face, sign),
        fraction: enter + 0,
      })
    },
  }
}

export function sdf(input: unknown, path: string): Geometry {
  plain(input, path)
  if (input.shape === 'volume') return volume(input, path)
  if (input.shape === 'sphere') {
    plain(input, path, ['kind', 'shape', 'center', 'radius'])
    const center = point(input.center, path + '/center')
    scalar(input.radius, path + '/radius')
    for (const c of center) extent(c, input.radius, path + '/radius')
    return sphere(center, input.radius)
  }
  if (input.shape === 'box') {
    plain(input, path, ['kind', 'shape', 'center', 'halfSize'])
    const center = point(input.center, path + '/center'),
      size = point(input.halfSize, path + '/halfSize')
    for (let k = 0; k < 3; k++) extent(center[k], size[k], child(path + '/halfSize', k))
    return box(center, size)
  }
  return fail(path + '/shape', 'expected sphere, box or volume')
}
