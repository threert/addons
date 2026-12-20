import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { composeTransform, transformPoint, transformVector, worldTransform } from '../../spatial/transform.ts'
import type { Point, Vec3, WorldTransform } from '../../types.ts'

export type LiveAnchorObject = T.Object3D | null | (() => T.Object3D | null | undefined)
export type LiveAnchorSource =
  LiveAnchorObject | { readonly object: LiveAnchorObject; readonly offset?: Point }
export type Source = { object: LiveAnchorObject; offset: Vec3 }
export interface BoneKey {
  readonly id: number
  readonly parent?: BoneKey
  readonly local: WorldTransform
  readonly world: WorldTransform
  readonly manualWorld: boolean
}

function valid(object: unknown, path: string): asserts object is T.Object3D {
  check((object as T.Object3D)?.isObject3D === true, path, 'expected an Object3D or Bone')
}
export function source(value: LiveAnchorSource, path: string): Source {
  const { object, offset } =
    value && typeof value === 'object' && 'object' in value ? value : { object: value, offset: undefined }
  if (object !== null && typeof object !== 'function') valid(object, path)
  const local = worldTransform({ position: offset === undefined ? [0, 0, 0] : offset }, path + '/offset')
  return { object, offset: local.position }
}

// A manually supplied affine matrix can include shear or a collapsed axis.
// Always keep its exact linear columns, even when no orientation can be inferred.
function matrix(m: T.Matrix4, path: string) {
  const e = m.elements
  const position = new T.Vector3(),
    q = new T.Quaternion(),
    scale = new T.Vector3()
  m.decompose(position, q, scale)
  if (m.determinantAffine() === 0) {
    scale.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]))
    if (!Number.isFinite(q.lengthSq())) q.identity()
  }
  return worldTransform(
    {
      position,
      rotation: q.normalize().toArray(),
      scale,
      basis: [
        [e[0], e[1], e[2]],
        [e[4], e[5], e[6]],
        [e[8], e[9], e[10]],
      ],
    },
    path,
  )
}

/** Capture each shared ancestor and each resolver once. No live Three.js object
 * survives in a key, so retaining a recording does not retain a removed rig. */
export function captureTree() {
  const bones = new Map<T.Object3D, BoneKey>()
  const visiting = new Set<T.Object3D>()
  const objects = new Map<() => T.Object3D | null | undefined, T.Object3D | null>()
  function read(o: T.Object3D, path: string): BoneKey {
    const found = bones.get(o)
    if (found) return found
    check(!visiting.has(o), path, 'cyclic Object3D hierarchy')
    visiting.add(o)
    const manualWorld = !o.matrixWorldAutoUpdate
    const parent = !manualWorld && o.parent ? read(o.parent, path) : undefined
    const local = manualWorld
      ? matrix(o.matrixWorld, path)
      : !o.matrixAutoUpdate
        ? matrix(o.matrix, path)
        : worldTransform({ position: o.position, rotation: o.quaternion.toArray(), scale: o.scale }, path)
    const world = parent ? composeTransform(parent.world, local) : local
    const key = { id: o.id, parent, local, world, manualWorld }
    bones.set(o, key)
    visiting.delete(o)
    return key
  }
  return ({ object }: Source, path: string) => {
    if (typeof object === 'function') {
      if (!objects.has(object)) objects.set(object, object() ?? null)
      object = objects.get(object)!
    }
    if (object == null) return null
    valid(object, path)
    return read(object, path)
  }
}

export function sameChain(a: BoneKey | null, b: BoneKey | null): boolean {
  if (!a || !b) return a === b
  return a.id === b.id && a.manualWorld === b.manualWorld && sameChain(a.parent ?? null, b.parent ?? null)
}

export function locate(key: WorldTransform, offset: Vec3, segment: number): WorldTransform {
  const position = offset[0] || offset[1] || offset[2] ? transformPoint(key, offset) : key.position
  return Object.freeze({ ...key, position, segment })
}

const axes: readonly Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
function linear(a: Vec3, b: Vec3, f: number): Vec3 {
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])]
}

function mix(a: WorldTransform, b: WorldTransform, f: number): WorldTransform {
  const qa = new T.Quaternion(...a.rotation),
    qb = new T.Quaternion(...b.rotation)
  const q = qa.clone().slerp(qb, f).normalize()
  const pose = {
    position: linear(a.position, b.position, f),
    scale: linear(a.scale, b.scale, f),
    rotation: q.toArray(),
  }
  if (!a.basis && !b.basis) return worldTransform(pose)
  // Interpolate affine residuals in their own rotating frames, not in world
  // columns, which would collapse a rigid blade through a half turn.
  qa.invert()
  qb.invert()
  function column(i: number): Vec3 {
    const start = new T.Vector3(...transformVector(a, axes[i])).applyQuaternion(qa)
    const end = new T.Vector3(...transformVector(b, axes[i])).applyQuaternion(qb)
    return start.lerp(end, f).applyQuaternion(q).toArray()
  }
  return worldTransform({ ...pose, basis: [column(0), column(1), column(2)] })
}

/** Only interpolate matching hierarchies. Compose after interpolating local
 * rotations so child sockets move in an arc around their joints. */
export function interpolateTree(f: number) {
  const cache = new Map<BoneKey, WorldTransform>()
  function read(a: BoneKey, b: BoneKey): WorldTransform {
    const existing = cache.get(b)
    if (existing) return existing
    const local = mix(a.local, b.local, f)
    const world = a.parent && b.parent ? composeTransform(read(a.parent, b.parent), local) : local
    cache.set(b, world)
    return world
  }
  return read
}
