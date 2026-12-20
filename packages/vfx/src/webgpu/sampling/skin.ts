import * as T from 'three/webgpu'
import { check, child } from '../../error.ts'
import { checked } from '../pool/device.ts'
import { releaseDrawResources } from '../release.ts'
import { skinKernel } from './skin-kernel.ts'
import { skinInput } from './geometry.ts'
import { budget, deviceOf, samplers, type Target } from './resource.ts'
import type { GpuSkinSurface, GpuSkinSource } from './types.ts'

const label = 'VFX surface | skin '
async function compile(device: GPUDevice) {
  const module = await checked(device, () =>
    device.createShaderModule({ label: label + 'kernel', code: skinKernel }),
  )
  const messages = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (messages.length) throw Error(messages.map(m => 'Skin WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  const entries: GPUBindGroupLayoutEntry[] = Array.from({ length: 8 }, (_, binding) => ({
    visibility: GPUShaderStage.COMPUTE,
    binding,
    ...(binding === 5
      ? {
          storageTexture: { access: 'write-only' as const, format: 'rgba32float' as const },
        }
      : {
          buffer: {
            type:
              binding < 3
                ? ('read-only-storage' as const)
                : binding < 5
                  ? ('storage' as const)
                  : ('uniform' as const),
            hasDynamicOffset: binding === 7,
          },
        }),
  }))
  const group = await checked(device, () =>
    device.createBindGroupLayout({ label: label + 'bindings', entries }),
  )
  const layout = await checked(device, () => device.createPipelineLayout({ bindGroupLayouts: [group] }))
  const programs = await checked(device, () =>
    Promise.all(
      ['deform', 'faces', 'reduce', 'pack'].map(entryPoint =>
        device.createComputePipelineAsync({
          label: label + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    ),
  )
  return { group, programs }
}
const cache = new WeakMap<GPUDevice, ReturnType<typeof compile>>()
function kernels(device: GPUDevice) {
  let result = cache.get(device)
  if (!result) {
    result = compile(device)
    cache.set(device, result)
    void result.catch(() => cache.delete(device))
  }
  return result
}

function finite(matrix: T.Matrix4, path: string) {
  const a = matrix.elements
  check(
    a.every(n => Number.isFinite(Math.fround(n))) &&
      a[3] === 0 &&
      a[7] === 0 &&
      a[11] === 0 &&
      Math.abs(a[15] - 1) < 1e-6,
    path,
    'expected a finite affine matrix',
  )
}
const groups = (n: number) => Math.ceil(n / 64)

/** Capture only the immutable mesh streams. Skinning, area reduction and
 * every random point and normal are evaluated on the device. */
export async function createGpuSkinSurface(
  target: Target,
  source: GpuSkinSource,
  options: { maxBytes?: number } = {},
): Promise<GpuSkinSurface> {
  const limit = budget(options, '/skin')
  const { mesh, skeleton, matrices, bones, vertices, triangles, leaves, texels, minimum, data, indices } =
    skinInput(source, limit)
  const device = await deviceOf(target),
    c = device.limits
  const stride = Math.max(16, c.minUniformBufferOffsetAlignment)
  const width = Math.min(c.maxTextureDimension2D, texels),
    height = Math.ceil(texels / width)
  const rows = Math.max(1, Math.log2(leaves))
  const bytes = minimum + rows * stride + (width * height - texels) * 16
  check(bytes <= limit, '/skin/maxBytes', 'skin buffers exceed the storage budget')
  check(height <= c.maxTextureDimension2D, '/skin/mesh', 'skin atlas exceeds device texture dimensions')
  check(
    Math.max(data.byteLength, indices.byteLength, 64 * bones, 8 * leaves) <=
      Math.min(c.maxStorageBufferBindingSize, c.maxBufferSize) && rows * stride <= c.maxBufferSize,
    '/skin/mesh',
    'skin buffers exceed device limits',
  )
  check(
    c.maxStorageBuffersPerShaderStage >= 5 &&
      c.maxStorageTexturesPerShaderStage >= 1 &&
      c.maxUniformBuffersPerShaderStage >= 2 &&
      c.maxDynamicUniformBuffersPerPipelineLayout >= 1 &&
      c.maxUniformBufferBindingSize >= 144 &&
      c.maxBindingsPerBindGroup >= 8 &&
      Math.min(c.maxComputeWorkgroupSizeX, c.maxComputeInvocationsPerWorkgroup) >= 64 &&
      groups(Math.max(vertices, leaves)) <= c.maxComputeWorkgroupsPerDimension,
    '/skin/device',
    'insufficient compute resources for skin sampling',
  )
  const { group, programs } = await kernels(device)
  const cleanup: (() => void)[] = []
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    releaseDrawResources(cleanup.splice(0))
  }
  function buffer(name: string, size: number, usage: number) {
    const value = device.createBuffer({ label: label + name, size, usage })
    cleanup.push(() => value.destroy())
    return value
  }
  try {
    const { texture, bind, transform, palette } = await checked(device, () => {
      const src = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      const host = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      const vertex = buffer('base', data.byteLength, src),
        faces = buffer('indices', indices.byteLength, src)
      const palette = matrices ?? buffer('bones', 64 * bones, src),
        positions = buffer('world', 16 * vertices, GPUBufferUsage.STORAGE)
      const area = buffer('tree', 8 * leaves, GPUBufferUsage.STORAGE)
      const transform = buffer('transform', 144, host),
        levels = buffer('levels', rows * stride, host)
      const texture = device.createTexture({
        label: label + 'atlas',
        size: [width, height],
        format: 'rgba32float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      })
      cleanup.push(() => texture.destroy())
      const bind = device.createBindGroup({
        label: label + 'streams',
        layout: group,
        entries: [
          { binding: 0, resource: { buffer: vertex } },
          { binding: 1, resource: { buffer: faces } },
          { binding: 2, resource: { buffer: palette, size: 64 * bones } },
          { binding: 3, resource: { buffer: positions } },
          { binding: 4, resource: { buffer: area } },
          { binding: 5, resource: texture.createView() },
          { binding: 6, resource: { buffer: transform } },
          { binding: 7, resource: { buffer: levels, size: 16 } },
        ],
      })
      const table = new Uint32Array((rows * stride) / 4)
      for (let i = 0; i < rows; i++) table[(i * stride) / 4] = leaves / 2 ** (i + 1)
      device.queue.writeBuffer(levels, 0, table)
      device.queue.writeBuffer(vertex, 0, data)
      device.queue.writeBuffer(faces, 0, indices)
      return { texture, bind, transform, palette }
    })
    const frame = new Float32Array(36),
      header = new Uint32Array(frame.buffer)
    header.set([vertices, triangles, leaves], 32)
    const matrix = new T.Matrix4(),
      values = matrices ? undefined : new Float32Array(16 * bones)
    const roots = new Set(skeleton.bones)
    function update() {
      check(!disposed, '/skin', 'surface disposed')
      check(
        mesh.skeleton === skeleton &&
          skeleton.bones.length === bones &&
          skeleton.boneInverses.length === bones,
        '/skin/mesh/skeleton',
        'rebuild the surface after changing the skin layout',
      )
      mesh.updateWorldMatrix(true, false)
      mesh.updateMatrixWorld(true)
      finite(mesh.bindMatrix, '/skin/mesh/bindMatrix')
      matrix.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
      finite(matrix, '/skin/mesh/matrixWorld')
      frame.set(mesh.bindMatrix.elements, 0)
      frame.set(matrix.elements, 16)
      header[35] = Number(mesh.matrixWorld.determinant() < 0)
      if (values) {
        for (const bone of roots) if (!roots.has(bone.parent as T.Bone)) bone.updateWorldMatrix(true, true)
        for (let i = 0; i < bones; i++) {
          matrix.multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
          finite(matrix, child('/skin/mesh/skeleton', i))
          values.set(matrix.elements, i * 16)
        }
      }
      const encoder = device.createCommandEncoder({ label: label + 'pose' })
      const pass = encoder.beginComputePass({ label: label + 'deform and measure' })
      let dispatches = 0,
        workgroups = 0
      function dispatch(stage: number, n: number, offset = 0) {
        pass.setPipeline(programs[stage])
        pass.setBindGroup(0, bind, [offset])
        pass.dispatchWorkgroups(groups(n))
        dispatches++
        workgroups += groups(n)
      }
      dispatch(0, vertices)
      dispatch(1, leaves)
      for (let w = leaves / 2, i = 0; w >= 1; w /= 2, i++) dispatch(2, w, i * stride)
      dispatch(3, Math.ceil(leaves / 2))
      pass.end()
      const job = encoder.finish()
      device.queue.writeBuffer(transform, 0, frame)
      if (values) device.queue.writeBuffer(palette, 0, values)
      device.queue.submit([job])
      return { dispatches, workgroups, uploadedBytes: frame.byteLength + (values?.byteLength ?? 0) }
    }
    await checked(device, update)
    const surface: GpuSkinSurface = Object.freeze({
      kind: 'skin',
      device,
      texture,
      triangles,
      vertices,
      storageBytes: bytes,
      update,
      get disposed() {
        return disposed
      },
      dispose,
    })
    samplers.add(surface)
    return surface
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
