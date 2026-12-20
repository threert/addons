import * as T from 'three/webgpu'
import type { Contact, ImpactKind } from '../fixtures/samples/impact-field/profile.ts'

export interface DroneTrack {
  id: number
  poses: number[][]
}
export interface Frame {
  guard: T.Vector3
  tip: T.Vector3
  left: T.Vector3
  right: T.Vector3
}
export interface Strike extends Contact {
  effect: ImpactKind
  point: T.Vector3
  normal: T.Vector3
  frame: number
  target: string
  /** Fraction along the current simulation interval. */
  fraction: number
}

/** Test fixture for actual mesh contacts, independent of the render camera.
 * Sweep 13 points along the recorded blade against the moving drone mesh.
 * Compare consecutive poses in drone-local space to include target motion. */
export function encounter(geometry: T.BufferGeometry, formation: DroneTrack[]) {
  const collider = new T.Mesh(geometry, new T.MeshBasicMaterial({ side: T.DoubleSide }))
  const ray = new T.Raycaster(),
    origin = new T.Vector3(),
    delta = new T.Vector3()
  const from = new T.Matrix4(),
    to = new T.Matrix4(),
    current = new T.Matrix4()
  const entries: T.Intersection[] = []
  function sweep(a: Frame, b: Frame, poses: number[][], i: number) {
    from.fromArray(poses[i - 1]).invert()
    current.fromArray(poses[i])
    to.copy(current).invert()
    let first: Pick<Strike, 'point' | 'normal' | 'fraction'> | undefined
    for (let n = 0; n <= 12; n++) {
      const u = 0.2 + (0.8 * n) / 12
      origin.lerpVectors(a.guard, a.tip, u).applyMatrix4(from)
      delta.lerpVectors(b.guard, b.tip, u).applyMatrix4(to).sub(origin)
      ray.far = delta.length()
      if (ray.far < 1e-6) continue
      ray.set(origin, delta.normalize())
      entries.length = 0
      const [hit] = ray.intersectObject(collider, false, entries)
      if (!hit?.face) continue
      const fraction = hit.distance / ray.far
      if (first && first.fraction <= fraction) continue
      const normal = hit.face.normal.clone()
      if (normal.dot(delta) > 0) normal.negate()
      first = {
        fraction,
        point: hit.point.clone().applyMatrix4(current),
        normal: normal.transformDirection(current),
      }
    }
    return first
  }

  let before: Frame | undefined
  const next = new Map<number, number>()
  const airborne = { left: false, right: false }
  function sample(i: number, pose: Frame) {
    const hits: Strike[] = []
    if (before) {
      if (before.tip.distanceTo(pose.tip) > 0.08)
        for (const { id, poses } of formation) {
          if (i < (next.get(id) ?? 0)) continue
          const hit = sweep(before, pose, poses, i)
          if (hit) {
            next.set(id, i + 8)
            hits.push({
              effect: 'ImpactSteel',
              id: 'Cut_' + id + '_' + i,
              target: 'Drone' + id,
              frame: i,
              ...hit,
            })
          }
        }
      for (const foot of ['left', 'right'] as const) {
        const y = pose[foot].y,
          last = before[foot].y
        if (last > 0.075) airborne[foot] = true
        if (!airborne[foot] || y > 0.049) continue
        airborne[foot] = false
        const fraction = (last - 0.049) / (last - y)
        const point = before[foot].clone().lerp(pose[foot], fraction).setY(0.019)
        hits.push({
          effect: 'ImpactStep',
          id: 'Step_' + foot + '_' + i,
          target: foot,
          frame: i,
          fraction,
          point,
          normal: new T.Vector3(0, 1, 0),
        })
      }
    }
    before = pose
    return hits
  }
  return { sample, dispose: () => collider.material.dispose() }
}
