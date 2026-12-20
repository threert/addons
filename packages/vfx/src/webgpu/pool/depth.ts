import { Matrix4, WebGPUCoordinateSystem, type Camera } from 'three/webgpu'
import { check, child } from '../../error.ts'
import { record } from '../../source.ts'
import { scalar } from '../../data/values.ts'
import type { GpuParticleDepth, GpuParticleDepthFrame, GpuParticleInputs } from './types.ts'

const path = '/pool/inputs/depth'

/** Capture a camera at the same instant as its native depth attachment. */
export function threeParticleDepth(
  camera: Camera,
  texture: GPUTexture,
  options: Pick<GpuParticleDepthFrame, 'clearDepth' | 'maxEdge'> = {},
): GpuParticleDepthFrame {
  record(options, path, ['clearDepth', 'maxEdge'])
  check(
    camera?.isCamera && camera.coordinateSystem === WebGPUCoordinateSystem,
    path + '/camera',
    'expected a Three camera with WebGPU clip coordinates',
  )
  camera.updateWorldMatrix(true, false)
  const viewProjection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  return { ...options, texture, viewProjection: viewProjection.toArray(), reversed: camera.reversedDepth }
}

/** Pack both transforms into the small pool command header. A missing
 * camera on a paused submission is harmless because no integration runs. */
export function writeDepth(
  depth: GpuParticleDepth | undefined,
  inputs: GpuParticleInputs,
  steps: number,
  f: Float32Array,
) {
  if (!('depth' in inputs)) {
    check(!depth || !steps, path, 'missing the current depth texture and camera')
    return
  }
  check(depth, path, 'pool has no depth contact')
  const frame = inputs.depth
  record(frame, path, ['texture', 'viewProjection', 'reversed', 'clearDepth', 'maxEdge'])
  const { texture, viewProjection, reversed = false, clearDepth = reversed ? 0 : 1, maxEdge } = frame
  const at = path + '/texture'
  check(
    typeof GPUTexture !== 'undefined' && texture instanceof GPUTexture,
    at,
    'expected a native GPUTexture',
  )
  check(
    texture.dimension === '2d' &&
      texture.depthOrArrayLayers === 1 &&
      texture.sampleCount === 1 &&
      texture.width >= 2 &&
      texture.height >= 2,
    at,
    'expected a single-sample 2D depth image at least 2×2',
  )
  check(
    texture.format.startsWith('depth') && (texture.usage & GPUTextureUsage.TEXTURE_BINDING) !== 0,
    at,
    'expected a sampleable depth texture',
  )
  check(typeof reversed === 'boolean', path + '/reversed', 'expected boolean')
  check(
    clearDepth === null || (typeof clearDepth === 'number' && clearDepth >= 0 && clearDepth <= 1),
    path + '/clearDepth',
    'expected a depth in [0,1] or null',
  )
  if ('maxEdge' in frame) {
    scalar(maxEdge, path + '/maxEdge')
    check(Math.fround(maxEdge) > 0, path + '/maxEdge', 'expected a positive edge length')
  }
  const matrix = path + '/viewProjection'
  check(
    (Array.isArray(viewProjection) ||
      viewProjection instanceof Float32Array ||
      viewProjection instanceof Float64Array) &&
      viewProjection.length === 16,
    matrix,
    'expected a column-major 4×4 matrix',
  )
  for (let i = 0; i < 16; i++) {
    scalar(viewProjection[i], child(matrix, i))
    f[16 + i] = viewProjection[i]
  }
  // Invert after rounding. Both matrices must describe the same GPU frustum.
  const inverse = new Matrix4().fromArray(f, 16).invert()
  check(
    inverse.elements.some(x => x !== 0) && inverse.elements.every(x => Number.isFinite(Math.fround(x))),
    matrix,
    'expected a matrix invertible in float32',
  )
  f.set(inverse.elements, 32)
  f[48] = clearDepth ?? -1
  f[49] = maxEdge ?? 0
  f[50] = reversed ? -1 : 1
  return texture
}

export function depthBindings(device: GPUDevice, layout: GPUBindGroupLayout) {
  // Birth-only and paused updates never sample. Keep a valid binding for
  // the common pipeline even before the application supplies its first frame.
  const blank = device.createTexture({
    label: 'VFX pool | idle depth',
    format: 'depth32float',
    size: [1, 1],
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  const cache = new WeakMap<GPUTexture, GPUBindGroup>()
  return {
    forTexture(texture: GPUTexture = blank) {
      let group = cache.get(texture)
      if (!group) {
        const resource = texture.createView({ dimension: '2d', aspect: 'depth-only', mipLevelCount: 1 })
        group = device.createBindGroup({
          label: 'VFX pool | depth',
          layout,
          entries: [{ binding: 0, resource }],
        })
        cache.set(texture, group)
      }
      return group
    },
    dispose() {
      blank.destroy()
    },
  }
}
