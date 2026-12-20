import * as T from 'three/webgpu'
import type { WorldTransform } from '../../types.ts'

export interface Affine {
  basis: T.Matrix3
  extent: number
  reason: string
}

const rotation = new T.Matrix4()
export function rotationBasis(out: T.Matrix3, q: T.Quaternion) {
  return out.setFromMatrix4(rotation.makeRotationFromQuaternion(q))
}
export function scaleBasis(a: T.Matrix3, x: number, y: number, z: number) {
  const e = a.elements
  for (let i = 0; i < 3; i++) {
    e[i] *= x
    e[i + 3] *= y
    e[i + 6] *= z
  }
  return a
}
export function columnLength(a: T.Matrix3, i: number) {
  const e = a.elements
  return Math.hypot(e[i], e[i + 1], e[i + 2])
}

// sqrt(||AᵀA||∞) bounds the maximum stretch even when the columns shear.
// Taking just the longest column can lose particles on the edge of a view.
export function maxStretch(basis: T.Matrix3) {
  const e = basis.elements
  let bound = 0
  for (let i = 0; i < 9; i += 3) {
    let sum = 0
    for (let j = 0; j < 9; j += 3) sum += Math.abs(e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2])
    bound = Math.max(bound, sum)
  }
  return Math.sqrt(bound)
}

const axes = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
const area = new T.Vector3(),
  dual = new T.Vector3()
/** Retain coordinates along the surviving axes of a flattened host matrix.
 * A collapsed dimension has no unique inverse. Its missing component is zero. */
export function inverseBasis(out: T.Matrix3, basis: T.Matrix3) {
  const e = out.elements
  e.fill(0)
  let first = 0,
    length = 0,
    pair = 0,
    surface = 0
  for (let i = 0; i < 3; i++) {
    const l = axes[i].fromArray(basis.elements, 3 * i).lengthSq()
    if (l > length) {
      first = i
      length = l
    }
  }
  if (!length) return out
  // Products of rotated, exactly collapsed axes can retain a few ulps.
  const tolerance = 64 * Number.EPSILON
  if (Math.abs(basis.determinant()) > length * Math.sqrt(length) * tolerance) return out.copy(basis).invert()
  for (let i = 0; i < 3; i++) {
    const a = area.crossVectors(axes[i], axes[(i + 1) % 3]).lengthSq()
    if (a > surface) {
      pair = i
      surface = a
    }
  }
  if (surface > length * length * tolerance * tolerance) {
    const next = (pair + 1) % 3
    area.crossVectors(axes[pair], axes[next]).divideScalar(surface)
    dual.crossVectors(axes[next], area)
    for (let i = 0; i < 3; i++) e[pair + 3 * i] = dual.getComponent(i)
    dual.crossVectors(area, axes[pair])
    for (let i = 0; i < 3; i++) e[next + 3 * i] = dual.getComponent(i)
  } else {
    for (let i = 0; i < 3; i++) e[first + 3 * i] = axes[first].getComponent(i) / length
  }
  return out
}

const outer = new T.Matrix3(),
  expected = new T.Matrix3()
function columns(out: T.Matrix3, [a, b, c]: NonNullable<WorldTransform['basis']>) {
  return out.set(a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2])
}
/** Full linear transform including playback, only when standard TRS would
 * put a scale on the wrong side of the particle or part rotation. */
export function affinePose(
  t: WorldTransform,
  r: T.Quaternion,
  scale: number,
  play?: T.Quaternion,
): Affine | undefined {
  const [x, y, z] = t.scale
  // A decomposed uniform Three matrix can differ by a few double precision ulps.
  const tolerance = 1e-12 * Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
  const unequal = Math.max(x, y, z) - Math.min(x, y, z) > tolerance
  if (!t.basis && !unequal && x > 0) return
  scaleBasis(rotationBasis(expected, r), x * scale, y * scale, z * scale)
  const basis = new T.Matrix3()
  let mismatch = false
  if (t.basis) {
    columns(basis, t.basis).multiplyScalar(scale)
    if (play) basis.premultiply(rotationBasis(outer, play))
    mismatch = basis.elements.some((a, i) => Math.abs(a - expected.elements[i]) > tolerance * scale)
  } else basis.copy(expected)
  if (!mismatch && !unequal && x > 0) return
  return {
    basis,
    extent: maxStretch(basis),
    reason: mismatch
      ? 'Host pose has shear or a non-TRS basis'
      : Math.min(x, y, z) <= 0
        ? 'Host pose has reflected or collapsed axes'
        : 'Host pose uses nonuniform scale',
  }
}

const orientation = new T.Quaternion()
/** Particle snapshots may have their own frame on a path or surface. */
export function simulationBasis(out: T.Matrix3, t: WorldTransform) {
  orientation.fromArray(t.rotation)
  if (t.basis) columns(out, t.basis)
  else scaleBasis(rotationBasis(out, orientation), ...t.scale)
  return orientation
}
