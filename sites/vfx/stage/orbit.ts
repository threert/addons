import * as T from 'three/webgpu'
import type { Sample } from './contract.ts'
export interface View {
  t: number
  orbit?: number
  pitch?: number
  tilt?: number
  zoom?: number
  off?: boolean
  hide?: boolean
  noMirror?: boolean
  noPost?: boolean
}

// The camera ray, its original roll and its framing are continuous as the
// orbit begins. Pick a depth near the visual subject, in metres, so that a
// distant spell can be examined without rotating it out of view.
export function orbitRig(id: string, camera: T.PerspectiveCamera) {
  const axis = new T.Vector3(),
    delta = new T.Vector3(),
    pivot = new T.Vector3()
  const turn = new T.Quaternion(),
    pitchQ = new T.Quaternion()
  function distance(s: Sample) {
    const m = s.marks
    const depth = (p: T.Vector3 | undefined, fallback: number) =>
      p ? delta.subVectors(p, camera.position).dot(axis) : fallback
    const d = Math.max(3.2, depth(s.hero, 5))
    const blend = (target: number, a: number, b: number) =>
      T.MathUtils.lerp(d, target, T.MathUtils.smoothstep(s.t, a, b))
    switch (id) {
      case 'scan':
        return blend(12, 2.85, 4.3)
      case 'qi':
        return blend(14, 2.35, 2.88)
      case 'blade':
        return Math.max(d, depth(m.blade, d))
      case 'court':
        return Math.max(6, depth(m.Focus, d))
      case 'ex':
        return d * 1.55
      case 'rift':
        return blend(T.MathUtils.clamp(depth(m.target, 180) * 0.72, 80, 195), 1.05, 3.9)
      case 'hole':
        return blend(depth(m.center, d), 0.7, 1.8)
      case 'field':
        return blend(depth(m.center, 30), 0.2, 1.4)
      case 'thunder':
        return depth(m.point, 23)
      case 'bloom':
        return blend(depth(m.Target, 32), 3.45, 5.2)
      case 'blast':
        return depth(m.point, 56)
      case 'eye':
        return depth(m.eye, 42)
      default:
        return d
    }
  }
  return (s: Sample, { orbit = 0, pitch = 0, tilt = 0, zoom = 1 }: View) => {
    camera.getWorldDirection(axis)
    const z = T.MathUtils.clamp(distance(s), 3.1, 200)
    pivot.copy(axis).multiplyScalar(z).add(camera.position)
    delta.copy(camera.position).sub(pivot)
    const oldPhi = Math.asin(T.MathUtils.clamp(delta.y / z, -1, 1))
    const turnAmount = T.MathUtils.smoothstep(Math.abs(Math.sin(orbit * 0.5)), 0, 0.32)
    const rise = turnAmount * T.MathUtils.smoothstep(z, 13, 45) * (id === 'rift' ? 0.425 : 0.19)
    const phi = T.MathUtils.clamp(oldPhi + tilt + rise, -1.46, 1.46)
    const radius = z / zoom
    delta.y = 0
    delta.normalize().applyAxisAngle(T.Object3D.DEFAULT_UP, orbit)
    const cos = radius * Math.cos(phi)
    delta.multiplyScalar(cos)
    delta.y = Math.max(0.21 - pivot.y, radius * Math.sin(phi) + pitch)
    camera.position.copy(pivot).add(delta)
    turn.setFromAxisAngle(T.Object3D.DEFAULT_UP, orbit)
    pitchQ.setFromAxisAngle(axis.set(1, 0, 0), oldPhi - Math.atan2(delta.y, cos))
    camera.quaternion.premultiply(turn).multiply(pitchQ)
  }
}
