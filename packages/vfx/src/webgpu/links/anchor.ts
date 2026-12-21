import { Matrix4, Vector3, type InstancedMesh, type Object3D } from 'three/webgpu'
import { check, child } from '../../error.ts'
import { id, record } from '../../source.ts'
import type { Vec3 } from '../../types.ts'

export type AnchorOffset = Vec3 | ((time: number, instance?: number) => Vec3 | Vector3)

export interface LayerAnchor<K extends string = string> {
  readonly kind: 'anchor'
  readonly layer: K
  readonly offset: AnchorOffset
  readonly instance?: number
}

export interface AnchorSample {
  readonly time: number
  readonly position: Vec3
  /** World metres per second. */
  readonly velocity: Vec3
  readonly speed: number
  /** Unit direction of motion, zero while stationary and at a cut. */
  readonly direction: Vec3
  /** Start of a new continuous segment. Never connect to an earlier sample. */
  readonly cut: boolean
}

const zero: Vec3 = Object.freeze([0, 0, 0] as const)
function coordinates(value: Vec3 | Vector3, path: string): Vec3 {
  const point = (value as Vector3)?.isVector3 ? (value as Vector3).toArray() : value
  check(
    Array.isArray(point) &&
      point.length === 3 &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]) &&
      Number.isFinite(point[2]),
    path,
    'expected three finite coordinates',
  )
  return Object.freeze([point[0], point[1], point[2]] as const)
}

function index(instance: number | undefined, path: string) {
  check(
    instance === undefined || (Number.isSafeInteger(instance) && instance >= 0),
    path,
    'expected a nonnegative instance index',
  )
}

/** Create once and reuse the same reference across frames for motion history.
 * The offset is local. Selecting an instance applies its CPU matrix before the
 * object's full world transform. Static offsets are copied at definition time. */
export function anchor<const K extends string>(
  layer: K,
  offset: AnchorOffset | Vector3 = zero,
  instance?: number,
): LayerAnchor<K> {
  id(layer, '/anchor/layer')
  index(instance, '/anchor/instance')
  const value = typeof offset === 'function' ? offset : coordinates(offset, '/anchor/offset')
  return Object.freeze({
    kind: 'anchor',
    layer,
    offset: value,
    ...(instance === undefined ? {} : { instance }),
  })
}

export interface AnchorRuntimeOptions {
  /** Break motion above this one-frame distance in world metres. Default 5. */
  readonly teleportDistance?: number
}

export interface AnchorRuntime {
  readonly disposed: boolean
  /** Borrow the object. Replacing it starts a fresh motion segment. */
  register(layer: string, object: Object3D): void
  /** Advance the absolute clock in seconds. Rewinding clears motion history. */
  begin(time: number): void
  /** First read captures a pose. Repeated reads in this frame share one frozen sample. */
  sample(ref: LayerAnchor): AnchorSample
  /** Forget all motion while keeping registered layers. */
  reset(): void
  dispose(): void
}

type Binding = { object: Object3D; token: symbol }
// Holding an old sample must not retain a replaced scene hierarchy.
type History = { token: symbol; frame: number; pose: AnchorSample }

export function createAnchorRuntime(options: AnchorRuntimeOptions = {}): AnchorRuntime {
  record(options as unknown, '/anchors', ['teleportDistance'])
  const { teleportDistance = 5 } = options
  check(
    Number.isFinite(teleportDistance) && teleportDistance > 0,
    '/anchors/teleportDistance',
    'expected a positive distance',
  )
  const bindings = new Map<string, Binding>()
  const visiting = new Set<LayerAnchor>()
  const matrix = new Matrix4()
  const point = new Vector3()
  let history = new WeakMap<LayerAnchor, History>()
  let time = 0,
    frame = 0,
    disposed = false
  function writable() {
    check(!disposed, '/anchors', 'anchor runtime disposed')
    check(!visiting.size, '/anchors', 'cannot change bindings or time while sampling')
  }
  function sample(ref: LayerAnchor): AnchorSample {
    check(!disposed, '/anchors', 'anchor runtime disposed')
    check(ref?.kind === 'anchor', '/anchor', 'expected a layer anchor')
    const path = child('/anchors', ref.layer)
    const binding = bindings.get(ref.layer)
    check(binding, path, 'missing anchor layer')
    const previous = history.get(ref)
    if (previous?.token === binding.token && previous.frame === frame) return previous.pose
    check(!visiting.has(ref), path, 'cyclic anchor callback')
    visiting.add(ref)
    try {
      const { object } = binding
      const { offset, instance } = ref
      index(instance, path + '/instance')
      const local = coordinates(
        typeof offset === 'function' ? offset(time, instance) : offset,
        path + '/offset',
      )
      object.updateWorldMatrix(true, false)
      point.set(...local)
      if (instance !== undefined) {
        const mesh = object as InstancedMesh
        check(mesh.isInstancedMesh, path + '/instance', 'expected an InstancedMesh')
        check(
          instance < mesh.count && instance < mesh.instanceMatrix.count,
          path + '/instance',
          'instance index out of range',
        )
        mesh.getMatrixAt(instance, matrix)
        point.applyMatrix4(matrix)
      }
      point.applyMatrix4(object.matrixWorld)
      const position = coordinates(point, path + '/position')
      const last = previous?.token === binding.token ? previous.pose : undefined
      const dt = last ? time - last.time : 0
      if (last)
        point.set(
          position[0] - last.position[0],
          position[1] - last.position[1],
          position[2] - last.position[2],
        )
      const distance = last ? point.length() : 0
      const cut = !last || distance > teleportDistance
      const moving = !cut && dt > 0 && distance > 0
      const speed = moving ? distance / dt : 0
      check(Number.isFinite(speed), path + '/speed', 'non-finite anchor speed')
      const direction = moving ? coordinates(point.normalize(), path + '/direction') : zero
      const velocity = moving ? coordinates(point.multiplyScalar(speed), path + '/velocity') : zero
      const pose = Object.freeze({ time, position, direction, velocity, speed, cut })
      history.set(ref, { token: binding.token, frame, pose })
      return pose
    } catch (error) {
      history.delete(ref)
      throw error
    } finally {
      visiting.delete(ref)
    }
  }
  return {
    get disposed() {
      return disposed
    },
    register(layer, object) {
      writable()
      id(layer, '/anchors/layer')
      check(object?.isObject3D, child('/anchors', layer), 'expected an Object3D')
      if (bindings.get(layer)?.object !== object) bindings.set(layer, { object, token: Symbol() })
    },
    begin(next) {
      writable()
      check(Number.isFinite(next), '/anchors/time', 'expected finite seconds')
      if (next < time) history = new WeakMap()
      time = next
      frame++
    },
    sample,
    reset() {
      writable()
      history = new WeakMap()
      time = 0
      frame = 0
    },
    dispose() {
      if (disposed) return
      writable()
      disposed = true
      history = new WeakMap()
      bindings.clear()
    },
  }
}
