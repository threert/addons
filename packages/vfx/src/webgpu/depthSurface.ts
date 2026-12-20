import { Matrix4, WebGPUCoordinateSystem, type Camera } from 'three/webgpu'
import { check } from '../error.ts'
import { record } from '../source.ts'
import type { DepthSurface, SurfaceProvider } from '../surfaces/index.ts'

export type DepthPixels = Pick<DepthSurface, 'width' | 'height' | 'depth'>
export type ThreeDepthOptions = Pick<DepthSurface, 'rowOrigin' | 'stride' | 'clearDepth' | 'maxEdge'>

/** Use an existing CPU depth image. A callback may also seek the camera to
 * the matching frame before returning pixels. No renderer or GPU readback. */
export function threeDepthSurface(
  camera: Camera,
  source: DepthPixels | ((time: number) => DepthPixels),
  options: ThreeDepthOptions = {},
): SurfaceProvider {
  check(camera?.isCamera, '', 'expected a Three camera')
  record(options as unknown, '', ['rowOrigin', 'stride', 'clearDepth', 'maxEdge'])
  const inverse = new Matrix4()
  return time => {
    const frame = typeof source === 'function' ? source(time) : source
    record(frame as unknown, '', ['width', 'height', 'depth'])
    camera.updateWorldMatrix(true, false)
    inverse.copy(camera.matrixWorldInverse).invert().multiply(camera.projectionMatrixInverse)
    // Three uses zero-to-one clip depth for reversed projection on both backends.
    const reversed = camera.reversedDepth
    const clipSpace = reversed || camera.coordinateSystem === WebGPUCoordinateSystem ? 'webgpu' : 'webgl'
    return {
      ...options,
      kind: 'depth',
      width: frame.width,
      height: frame.height,
      depth: frame.depth,
      inverseViewProjection: inverse.toArray(),
      clipSpace,
      reversed,
    }
  }
}
