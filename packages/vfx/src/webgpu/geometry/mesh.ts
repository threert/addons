import {
  BufferGeometry,
  StreamDrawUsage,
  type BufferAttribute,
  type InterleavedBufferAttribute,
} from 'three/webgpu'
import { check, child } from '../../error.ts'
import { releaseDrawResources } from '../release.ts'

export function nativeGeometry(value: unknown): value is BufferGeometry {
  return (
    value instanceof BufferGeometry ||
    !!(
      value &&
      typeof value === 'object' &&
      'isBufferGeometry' in value &&
      value.isBufferGeometry === true &&
      'getAttribute' in value &&
      typeof value.getAttribute === 'function' &&
      'dispose' in value &&
      typeof value.dispose === 'function'
    )
  )
}

function changed(a: BufferAttribute | InterleavedBufferAttribute, initial: boolean) {
  const buffer = 'isInterleavedBufferAttribute' in a ? a.data : a
  // Explicit version bumps let a second view reuse the same GPU buffers.
  if (initial) buffer.setUsage(StreamDrawUsage)
  else buffer.needsUpdate = true
}

function checkMesh(geometry: BufferGeometry, dynamic: boolean, initial: boolean) {
  const position = geometry.getAttribute('position')
  const at = '/geometry/attributes'
  check(
    position?.itemSize === 3 && Number.isSafeInteger(position.count) && position.count > 0,
    at + '/position',
    'expected 3D vertex positions',
  )
  for (const [name, a] of Object.entries(geometry.attributes)) {
    if (
      'isInstancedBufferAttribute' in a ||
      ('isInterleavedBufferAttribute' in a && 'isInstancedInterleavedBuffer' in a.data)
    )
      continue
    if (a.count !== position.count) check(false, child(at, name), 'expected one attribute per vertex')
    if (dynamic) changed(a, initial)
  }
  const index = geometry.getIndex()
  if (index) {
    check(
      index.itemSize === 1 &&
        !index.normalized &&
        index.count % 3 === 0 &&
        (index.array instanceof Uint16Array || index.array instanceof Uint32Array) &&
        index.array.length === index.count &&
        index.array.every(i => i < position.count),
      '/geometry/index',
      'expected triangle indices within the vertex buffer',
    )
    if (dynamic) changed(index, initial)
  }
}

/** Native resources may carry conservative bounds from an external host. */
export function prepareMesh(
  geometry: BufferGeometry,
  mode: 'borrowed' | 'factory',
  dynamic: boolean,
  initial: boolean,
) {
  check(nativeGeometry(geometry), '/geometry', 'expected a BufferGeometry')
  try {
    checkMesh(geometry, dynamic, initial)
    if (mode !== 'borrowed' || !geometry.boundingBox) geometry.computeBoundingBox()
    if (mode !== 'borrowed' || !geometry.boundingSphere) geometry.computeBoundingSphere()
    const sphere = geometry.boundingSphere
    check(
      sphere &&
        Number.isFinite(sphere.radius) &&
        sphere.radius >= 0 &&
        Number.isFinite(sphere.center.x) &&
        Number.isFinite(sphere.center.y) &&
        Number.isFinite(sphere.center.z),
      '/geometry/attributes/position',
      'expected finite local bounds',
    )
    return geometry
  } catch (error) {
    if (initial && mode !== 'borrowed') releaseDrawResources([geometry], error)
    throw error
  }
}
