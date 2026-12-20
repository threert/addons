import { point, scalar, vec, vector } from '../data/values.ts'
import { check, child } from '../error.ts'
import { record } from '../source.ts'
import type { Point, Vec3 } from '../types.ts'
import type { Quat, WorldPose, WorldTransform } from './types.ts'

const identity: Quat = Object.freeze([0, 0, 0, 1])
const one = vec(1, 1, 1)

function coordinates(v: unknown, p: string): Vec3 {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const { x, y, z } = v as { x: unknown; y: unknown; z: unknown }
    scalar(x, p + '/x')
    scalar(y, p + '/y')
    scalar(z, p + '/z')
    return vec(x, y, z)
  }
  return point(v, p)
}

function normalized(x: number, y: number, z: number, w: number, p: string): Quat {
  const length = Math.hypot(x, y, z, w)
  check(Number.isFinite(length) && length > 0, p, 'degenerate quaternion')
  if (length < 1e-300) return normalized(x / length, y / length, z / length, w / length, p)
  return Object.freeze([x / length, y / length, z / length, w / length])
}
function quaternion(v: unknown, p: string): Quat {
  check(Array.isArray(v) && v.length === 4, p, 'expected an xyzw quaternion')
  for (let i = 0; i < 4; i++) scalar(v[i], child(p, i))
  return normalized(v[0], v[1], v[2], v[3], p)
}

/** Read arrays or engine-style xyz points without retaining mutable host data. */
export function worldTransform(value: Point | WorldPose, p = '/transform'): WorldTransform {
  if (Array.isArray(value) || (value && typeof value === 'object' && 'x' in value)) {
    return Object.freeze({ position: coordinates(value, p), rotation: identity, scale: one })
  }
  record(value, p, ['position', 'rotation', 'scale', 'basis', 'segment'])
  const { segment } = value
  check(
    segment === undefined || (typeof segment === 'number' && Number.isSafeInteger(segment) && segment >= 0),
    p + '/segment',
    'expected a non-negative safe integer',
  )
  const position = coordinates(value.position, p + '/position')
  const rotation = value.rotation === undefined ? identity : quaternion(value.rotation, p + '/rotation')
  let scale = one
  if (typeof value.scale === 'number') {
    scalar(value.scale, p + '/scale')
    scale = vec(value.scale, value.scale, value.scale)
  } else if (value.scale !== undefined) scale = coordinates(value.scale, p + '/scale')
  const pose = { position, rotation, scale, ...(segment !== undefined && { segment }) }
  if (value.basis === undefined) return Object.freeze(pose)
  const axes = value.basis
  check(Array.isArray(axes) && axes.length === 3, p + '/basis', 'expected three world matrix columns')
  const basis = Object.freeze([
    point(axes[0], p + '/basis/0'),
    point(axes[1], p + '/basis/1'),
    point(axes[2], p + '/basis/2'),
  ] as const)
  return Object.freeze({ ...pose, basis })
}

/** Apply scale in local coordinates, then rotate. No translation. */
export function transformVector(pose: WorldTransform, local: Vec3): Vec3 {
  vector(local, '/vector')
  if (pose.basis) {
    const [a, b, c] = pose.basis,
      [x, y, z] = local
    const result = vec(
      x * a[0] + y * b[0] + z * c[0],
      x * a[1] + y * b[1] + z * c[1],
      x * a[2] + y * b[2] + z * c[2],
    )
    vector(result, '/vector')
    return result
  }
  const [x, y, z, w] = pose.rotation
  const a = local[0] * pose.scale[0],
    b = local[1] * pose.scale[1],
    c = local[2] * pose.scale[2]
  const i = 2 * (y * c - z * b),
    j = 2 * (z * a - x * c),
    k = 2 * (x * b - y * a)
  const result = vec(a + w * i + y * k - z * j, b + w * j + z * i - x * k, c + w * k + x * j - y * i)
  vector(result, '/vector')
  return result
}

export function transformPoint(pose: WorldTransform, offset: Vec3): Vec3 {
  const v = transformVector(pose, offset),
    p = pose.position
  const result = vec(p[0] + v[0], p[1] + v[1], p[2] + v[2])
  vector(result, '/point')
  return result
}

/** Parent * local. Unit inputs stay unit under repeated composition. */
export function composeRotation(parent: Quat, local: Quat): Quat {
  const [x, y, z, w] = parent,
    [a, b, c, d] = local
  return normalized(
    w * a + x * d + y * c - z * b,
    w * b - x * c + y * d + z * a,
    w * c + x * b - y * a + z * d,
    w * d - x * a - y * b - z * c,
    '/rotation',
  )
}

/** Exact affine composition. Preserve the world columns if a skewed basis
 * or a rotated child under nonuniform parent scale could introduce shear. */
export function composeTransform(parent: WorldTransform, local: WorldTransform): WorldTransform {
  const a = parent.scale,
    b = local.scale,
    scale = vec(a[0] * b[0], a[1] * b[1], a[2] * b[2])
  vector(scale, '/scale')
  const result = {
    position: transformPoint(parent, local.position),
    rotation: composeRotation(parent.rotation, local.rotation),
    scale,
  }
  if (!parent.basis && !local.basis && a[0] === a[1] && a[1] === a[2]) return Object.freeze(result)
  const axis = (v: Vec3) => transformVector(parent, transformVector(local, v))
  const basis = Object.freeze([axis([1, 0, 0]), axis([0, 1, 0]), axis([0, 0, 1])] as const)
  return Object.freeze({ ...result, basis })
}
