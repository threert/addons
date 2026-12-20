import { check, child } from '../../error.ts'
import { record } from '../../source.ts'
import { point, vec } from '../../data/values.ts'
import { preciseGrid } from '../../surfaces/device.ts'
import type { SurfaceBuffer } from '../../surfaces/types.ts'
import type { Vec3 } from '../../types.ts'
import { checked } from '../pool/device.ts'
import { budget, deviceOf, samplers, type Target } from './resource.ts'
import type { GpuSdfSource, GpuSdfSurface } from './types.ts'

const at = '/sdf'
function samples(data: SurfaceBuffer, count: number) {
  const p = at + '/distances'
  check(
    (Array.isArray(data) || data instanceof Float32Array || data instanceof Float64Array) &&
      data.length === count,
    p,
    'expected ' + count + ' samples in a number array, Float32Array or Float64Array',
  )
  const result = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const x = data[i]
    if (typeof x !== 'number' || !Number.isFinite(Math.fround(x)))
      check(false, child(p, i), 'expected a finite float')
    result[i] = x
  }
  return result
}

function snapshot(source: GpuSdfSource, limit: number) {
  record(source as unknown, at)
  const borrowed = 'texture' in source
  record(
    source as unknown,
    at,
    borrowed
      ? ['origin', 'spacing', 'texture']
      : ['kind', 'shape', 'dimensions', 'origin', 'spacing', 'distances'],
  )
  const origin = point(source.origin, at + '/origin'),
    spacing = point(source.spacing, at + '/spacing')
  let dimensions: Vec3, texture: GPUTexture | undefined
  if (borrowed) {
    texture = source.texture
    check(
      texture?.dimension === '3d' &&
        texture.format === 'r32float' &&
        texture.sampleCount === 1 &&
        !!(texture.usage & GPUTextureUsage.TEXTURE_BINDING),
      at + '/texture',
      'expected a sampled 3D r32float texture',
    )
    dimensions = vec(texture.width, texture.height, texture.depthOrArrayLayers)
  } else {
    check(
      source.kind === 'sdf' && source.shape === 'volume',
      at + '/shape',
      'expected a signed distance volume',
    )
    dimensions = point(source.dimensions, at + '/dimensions')
  }
  for (const [i, n] of dimensions.entries())
    check(
      Number.isSafeInteger(n) && n >= 2,
      child(at + '/dimensions', i),
      'expected at least two samples on each axis',
    )
  const count = dimensions.reduce((s, n) => s * n, 1)
  check(count <= 16777216, at + '/dimensions', 'distance volume exceeds 16,777,216 samples')
  check(
    preciseGrid(origin, spacing, dimensions),
    at + '/spacing',
    'expected positive spacing within float32 precision',
  )
  const storageBytes = borrowed ? 0 : count * 4
  check(storageBytes <= limit, at + '/maxBytes', 'distance texture exceeds its storage budget')
  const values = borrowed ? undefined : samples(source.distances, count)
  return { texture, origin, spacing, dimensions, count, storageBytes, values }
}

export async function createGpuSdfSurface(
  target: Target,
  source: GpuSdfSource,
  options: { maxBytes?: number } = {},
): Promise<GpuSdfSurface> {
  const {
    texture: borrowed,
    origin,
    spacing,
    dimensions,
    count,
    storageBytes,
    values,
  } = snapshot(source, budget(options, at))
  const device = await deviceOf(target)
  check(
    Math.max(...dimensions) <= device.limits.maxTextureDimension3D,
    at + '/dimensions',
    'texture exceeds the device dimension limit',
  )
  const [width, height, depthOrArrayLayers] = dimensions
  const size = { width, height, depthOrArrayLayers }
  let owned: GPUTexture | undefined,
    disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    owned?.destroy()
  }
  function upload(values: Float32Array<ArrayBuffer>) {
    device.queue.writeTexture(
      { texture: owned! },
      values,
      { bytesPerRow: 4 * width, rowsPerImage: height },
      size,
    )
    return { uploadedBytes: values.byteLength }
  }
  try {
    const texture = await checked(device, () => {
      if (borrowed) {
        // A native texture has no public device property. Validate ownership
        // with a real bind group before any simulation can consume it.
        const layout = device.createBindGroupLayout({
          entries: [
            {
              binding: 0,
              visibility: GPUShaderStage.COMPUTE,
              texture: { sampleType: 'unfilterable-float', viewDimension: '3d' },
            },
          ],
        })
        device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: borrowed.createView({ mipLevelCount: 1 }) }],
        })
        return borrowed
      }
      owned = device.createTexture({
        label: 'VFX surface | SDF',
        dimension: '3d',
        format: 'r32float',
        size,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      upload(values!)
      return owned
    })
    const surface: GpuSdfSurface = Object.freeze({
      kind: 'sdf',
      origin,
      spacing,
      dimensions,
      texture,
      device,
      storageBytes,
      dispose,
      get disposed() {
        return disposed
      },
      update(data: SurfaceBuffer) {
        check(!disposed, at, 'surface disposed')
        check(owned, at + '/texture', 'update the borrowed texture through its owner')
        return upload(samples(data, count))
      },
    })
    samplers.add(surface)
    return surface
  } catch (error) {
    dispose()
    throw error
  }
}
