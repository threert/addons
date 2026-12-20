import * as T from 'three/webgpu'
import { evaluate, type Output } from '../../model.ts'
import type { DataRow } from '../../data/types.ts'

/** A bound that remains conservative through every angle of a hinge. */
export function offsetRadius(o: Output) {
  const [x, y, z] = o.offset ?? [0, 0, 0]
  if (!o.pivot) return Math.hypot(x, y, z)
  const [a, b, c] = o.pivot
  return Math.hypot(a, b, c) + Math.hypot(x - a, y - b, z - c)
}

/** Borrow the result until the next call, including its vectors and quaternion. */
export function createTransform() {
  const pivot = new T.Vector3(),
    axis = new T.Vector3(),
    hinge = new T.Quaternion(),
    angles = new T.Euler()
  const result = {
    offset: new T.Vector3(),
    rotation: new T.Quaternion(),
    scale: new T.Vector3(),
    tint: new T.Vector3(),
    gain: 1,
    roll: 0,
  }
  const { offset, rotation, scale, tint } = result
  return (o: Output, age: number, attributes?: DataRow) => {
    if (o.offset) offset.fromArray(o.offset)
    else offset.setScalar(0)
    if (o.rotation) rotation.setFromEuler(angles.set(...o.rotation, 'XYZ'))
    else rotation.identity()
    if (o.hinge) {
      axis.fromArray(o.hinge.axis).normalize()
      hinge.setFromAxisAngle(axis, evaluate(o.hinge.angle, age))
      if (o.pivot) pivot.fromArray(o.pivot)
      else pivot.setScalar(0)
      offset.sub(pivot).applyQuaternion(hinge).add(pivot)
      rotation.premultiply(hinge)
    } else if (o.pivot) {
      pivot.fromArray(o.pivot)
      offset.sub(pivot).applyQuaternion(rotation).add(pivot)
    }
    // Camera-facing sprites can carry only the twist about local +Z.
    result.roll = o.hinge ? 2 * Math.atan2(rotation.z, rotation.w) : (o.rotation?.[2] ?? 0)
    if (Array.isArray(o.scale)) scale.fromArray(o.scale)
    else scale.setScalar(o.scale ?? 1)
    if (o.tint) tint.fromArray(o.tint)
    else tint.setScalar(1)
    const g = o.gain
    if (g === undefined || typeof g === 'number') result.gain = g ?? 1
    else if (Array.isArray(g)) result.gain = Math.max(0, evaluate(g, age))
    else {
      const value = attributes?.[g.attribute]
      if (typeof value !== 'number') throw TypeError('Missing particle gain attribute ' + g.attribute)
      result.gain = Math.max(0, g.base + g.scale * value)
      if (!Number.isFinite(Math.fround(result.gain)))
        throw RangeError('Particle gain exceeds the float range')
    }
    return result
  }
}
