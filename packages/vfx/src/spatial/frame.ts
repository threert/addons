import { vec, vector } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import type { PathFrame, Quat } from './types.ts'

export type Basis = Pick<PathFrame, 'tangent' | 'normal' | 'binormal' | 'rotation'>
export const X = vec(1, 0, 0)
const Y = vec(0, 1, 0),
  Z = vec(0, 0, 1)
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export function unit(v: Vec3, length = Math.hypot(...v)): Vec3 {
  if (length > 0 && length < 1e-300) return unit([v[0] / length, v[1] / length, v[2] / length])
  return vec(v[0] / length, v[1] / length, v[2] / length)
}

// Read the rotation matrix by columns. Use the largest component close to
// a half turn, then choose the quaternion hemisphere of the previous frame.
function orientation(a: Vec3, b: Vec3, c: Vec3, previous?: Quat): Quat {
  const trace = a[0] + b[1] + c[2]
  let x: number, y: number, z: number, w: number
  if (trace > 0) {
    x = b[2] - c[1]
    y = c[0] - a[2]
    z = a[1] - b[0]
    w = 1 + trace
  } else if (a[0] >= b[1] && a[0] >= c[2]) {
    x = 1 + a[0] - b[1] - c[2]
    y = a[1] + b[0]
    z = a[2] + c[0]
    w = b[2] - c[1]
  } else if (b[1] >= c[2]) {
    x = a[1] + b[0]
    y = 1 - a[0] + b[1] - c[2]
    z = b[2] + c[1]
    w = c[0] - a[2]
  } else {
    x = a[2] + c[0]
    y = b[2] + c[1]
    z = 1 - a[0] - b[1] + c[2]
    w = a[1] - b[0]
  }
  const flip = previous && x * previous[0] + y * previous[1] + z * previous[2] + w * previous[3] < 0
  const length = Math.hypot(x, y, z, w) * (flip ? -1 : 1)
  return Object.freeze([x / length, y / length, z / length, w / length])
}

export function transport(tangent: Vec3, previous?: Basis, up: Vec3 = Y): Basis {
  let guide: Vec3
  if (previous) {
    const a = previous.tangent,
      n = previous.normal
    if (tangent[0] === a[0] && tangent[1] === a[1] && tangent[2] === a[2]) return previous
    // The shortest rotation a -> tangent, applied to n perpendicular to a.
    // At a reversal the axis is ambiguous. Keep n and turn the binormal.
    const denom = 1 + dot(a, tangent)
    const k = denom > 1e-8 ? dot(n, tangent) / denom : 0
    guide = [n[0] - k * (a[0] + tangent[0]), n[1] - k * (a[1] + tangent[1]), n[2] - k * (a[2] + tangent[2])]
  } else guide = unit(up)
  let side = cross(tangent, guide)
  if (dot(side, side) < 1e-16) side = cross(tangent, cross(Math.abs(tangent[2]) < 0.9 ? Z : X, tangent))
  const binormal = unit(side),
    normal = unit(cross(binormal, tangent))
  return { tangent, normal, binormal, rotation: orientation(tangent, normal, binormal, previous?.rotation) }
}

/** Roll about the transported tangent without changing the curve derivative. */
export function roll(basis: Basis, angle: number): Basis {
  if (!angle) return basis
  const { tangent, normal: n, binormal: b, rotation: q } = basis
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const normal = vec(c * n[0] + s * b[0], c * n[1] + s * b[1], c * n[2] + s * b[2])
  const binormal = vec(c * b[0] - s * n[0], c * b[1] - s * n[1], c * b[2] - s * n[2])
  // Compose q with a local +X rotation. Its sign stays continuous when
  // a moving closed curve crosses the +/-pi roll boundary.
  const u = Math.cos(angle * 0.5),
    v = Math.sin(angle * 0.5)
  const rotation: Quat = Object.freeze([
    q[0] * u + q[3] * v,
    q[1] * u + q[2] * v,
    q[2] * u - q[1] * v,
    q[3] * u - q[0] * v,
  ])
  return { tangent, normal, binormal, rotation }
}

export function frame(basis: Basis, position: Vec3, t: number, distance: number, offset?: Vec3): PathFrame {
  const { tangent: a, normal: b, binormal: c, rotation } = basis
  if (offset !== undefined) {
    vector(offset, '/offset')
    const [x, y, z] = offset
    position = vec(
      position[0] + x * a[0] + y * b[0] + z * c[0],
      position[1] + x * a[1] + y * b[1] + z * c[1],
      position[2] + x * a[2] + y * b[2] + z * c[2],
    )
    vector(position, '/position')
  }
  return Object.freeze({ position, tangent: a, normal: b, binormal: c, rotation, t, distance })
}
