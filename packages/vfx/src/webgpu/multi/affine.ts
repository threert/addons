import * as T from 'three/webgpu'

// A unit quaternion always has |w| <= 1. Mesh vertices consume neither
// velocity.xyz nor a separate orientation when all three axes are supplied.
// Keep velocity.w (curve time) and size.w (atlas frame) in their usual slots.
export const matrixTag = 2
const x = new T.Vector3(),
  y = new T.Vector3(),
  z = new T.Vector3()
const rotation = new T.Matrix4(),
  orientation = new T.Quaternion()

/** Write the world axes, including birth and part size, before lifetime curves.
 * Orthogonal, right-handed axes still fit the ordinary quaternion stream.
 * Reflection, shear and collapsed axes need all nine matrix coefficients. */
export function encodeMesh(row: Float32Array, basis: T.Matrix3): void {
  const e = basis.elements
  for (let i = 0; i < 9; i++)
    if (!Number.isFinite(Math.fround(e[i]))) throw RangeError('Mesh basis exceeds the float range')
  x.fromArray(e, 0)
  y.fromArray(e, 3)
  z.fromArray(e, 6)
  const a = x.length(),
    b = y.length(),
    c = z.length()
  if (a > 0 && b > 0 && c > 0 && Number.isFinite(Math.fround(Math.max(a, b, c)))) {
    x.divideScalar(a)
    y.divideScalar(b)
    z.divideScalar(c)
    // A rotation can pass through the Float32 staging row before composition.
    const tolerance = 4e-7
    if (
      Math.abs(x.dot(y)) <= tolerance &&
      Math.abs(y.dot(z)) <= tolerance &&
      Math.abs(z.dot(x)) <= tolerance &&
      basis.determinant() > 0
    ) {
      orientation
        .setFromRotationMatrix(rotation.makeBasis(x, y, z))
        .normalize()
        .toArray(row, 8)
      row[12] = a
      row[13] = b
      row[14] = c
      return
    }
  }
  for (let i = 0; i < 3; i++) {
    row[4 + i] = e[i]
    row[8 + i] = e[3 + i]
    row[12 + i] = e[6 + i]
  }
  row[11] = matrixTag
}
