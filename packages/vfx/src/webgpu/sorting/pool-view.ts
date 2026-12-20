import type * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { sortView } from './index.ts'

/** The projected diameter of a reference sphere, divided by viewport height,
 * is radius * projection[5] / clip.w. View offsets and camera zoom are
 * already folded into the Three projection matrix. */
export function projectedView(camera: T.Camera | undefined) {
  const path = '/frame/sortCamera'
  check(camera?.isCamera, path, 'expected a sort camera or first view for projected mesh selection')
  const view = sortView(camera)
  const matrix = camera.projectionMatrix,
    m = matrix?.elements
  check(
    m?.length === 16 && m.every(Number.isFinite) && typeof matrix.determinant === 'function',
    path,
    'expected a camera projection for mesh LOD',
  )
  const scale = Math.fround(Math.abs(m[5])),
    det = matrix.determinant()
  const perspective = m[11] === -1 && m[15] === 0
  check(
    m[3] === 0 &&
      m[7] === 0 &&
      (perspective || (m[11] === 0 && m[15] === 1)) &&
      scale > 0 &&
      Number.isFinite(scale) &&
      Number.isFinite(det) &&
      det !== 0,
    path,
    'expected a finite perspective or orthographic projection for mesh LOD',
  )
  return { view, scale, perspective }
}
