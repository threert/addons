import { storageBackend } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'
import * as T from 'three/webgpu'
import { instanceIndex, storage } from 'three/tsl'
import { particleSortCost, sortBlock, type SortKeys } from '../../sorting/index.ts'
import type { ParticleSort } from '../../types.ts'
import type { Batch } from '../output.ts'
import { kernels } from './kernels.ts'

type Attribute = T.InterleavedBuffer | T.BufferAttribute

/** The compute attributes remain the unsorted input. The vertex attributes
 * have separate device buffers with the same layouts, so moving the camera
 * never mutates a resident interval or a cached, partially uploaded row. */
export function createDeviceSort(renderer: T.WebGPURenderer, batch: Batch, sort: ParticleSort) {
  const access = storageBackend(renderer)
  if (!access || !batch.writable) throw TypeError('Particle sort requires writable WebGPU attributes')
  const backend = access,
    { device } = backend,
    { capacity, sidecar, writable } = batch
  const components = sidecar?.components ?? 0
  const plan = particleSortCost(sort, capacity, components)
  const geometry = batch.mesh.geometry
  const scale = geometry.getAttribute('fxScale')
  const center = geometry.getAttribute('fxCenter')
  const material = geometry.getAttribute('fxMaterial0')
  if (
    !(scale instanceof T.BufferAttribute) ||
    !(center instanceof T.InterleavedBufferAttribute) ||
    (sidecar && !(material instanceof T.InterleavedBufferAttribute))
  )
    throw TypeError('Invalid particle sort source layout')
  const materialSource = material instanceof T.InterleavedBufferAttribute ? material.data : undefined
  const originalScale = scale
  const shaders = kernels(device, !!sidecar)
  const owned: GPUBuffer[] = [],
    vertices: Attribute[] = []
  let sortRows: T.StorageBufferAttribute | undefined
  let disposed = false

  function dispose() {
    if (disposed) return
    disposed = true
    // Three removes rendered attributes on geometry disposal. A prewarmed
    // or never-visible batch may not have a geometry listener yet.
    releaseDrawResources([
      sortRows,
      ...owned.map(b => () => b.destroy()),
      ...vertices.map(a => () => {
        if (backend.has(a) && backend.get(a).buffer) backend.destroyAttribute(a)
      }),
    ])
  }
  function buffer(name: string, size: number, usage: GPUBufferUsageFlags, mappedAtCreation = false) {
    const gpu = device.createBuffer({ label: 'VFX sort | ' + name, size, usage, mappedAtCreation })
    owned.push(gpu)
    return gpu
  }
  function resident(attribute: Attribute) {
    const b = backend.get(attribute).buffer
    if (!b || !(b.usage & GPUBufferUsage.STORAGE)) throw Error('Missing WebGPU particle storage buffer')
    return b
  }
  function destination(attribute: Attribute) {
    vertices.push(attribute)
    backend.createStorageAttribute(attribute)
    return resident(attribute)
  }
  function bind(layout: GPUBindGroupLayout, buffers: GPUBuffer[]) {
    return device.createBindGroup({
      layout,
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
  }

  try {
    const padded = 2 ** Math.ceil(Math.log2(capacity))
    // The gather's second word is the pre-sort ordinal. Motion can borrow
    // this buffer on the GPU without staging or a second permutation.
    const history = batch.motion
    if (history) {
      sortRows = new T.StorageBufferAttribute(new Uint32Array(padded * 2), 2)
      sortRows.name = 'VFX sort | canonical rows'
      history.index = storage(sortRows, 'uvec2', padded).toReadOnly().element(instanceIndex).y
    }
    const pairs = sortRows ? destination(sortRows) : buffer('pairs', padded * 8, GPUBufferUsage.STORAGE)
    const config = buffer('config', 48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
    const stages = buffer('stages', 256 * Math.max(1, plan.dispatches - 2), GPUBufferUsage.UNIFORM, true)
    const words = new Uint32Array(stages.getMappedRange())
    const passes: GPUComputePipeline[] = []
    for (let span = 2 * sortBlock; span <= padded; span *= 2) {
      for (let jump = span / 2; jump >= sortBlock / 2; jump /= 2) {
        words.set([span, jump], passes.length * 64)
        passes.push(jump === sortBlock / 2 ? shaders.finish : shaders.cross)
      }
    }
    stages.unmap()
    const control = device.createBindGroup({
      layout: shaders.control,
      entries: [
        { binding: 0, resource: { buffer: pairs } },
        { binding: 1, resource: { buffer: config } },
        { binding: 2, resource: { buffer: stages, size: 8 } },
      ],
    })
    const upload = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    const custom = sort.by === 'attribute' ? buffer('attribute', 4 * capacity, upload) : undefined
    const sources = sidecar ? buffer('materials', sidecar.data.byteLength, upload) : undefined

    const outputRows = new T.InstancedInterleavedBuffer(batch.data, center.data.stride)
    const outputScale = new T.InstancedBufferAttribute(scale.array, 4)
    const outputMaterials = sidecar ? new T.InstancedInterleavedBuffer(sidecar.data, components) : undefined
    const rowsGPU = destination(outputRows),
      scaleGPU = destination(outputScale)
    const materialsGPU = outputMaterials && destination(outputMaterials)
    // The two stream owners can share the host mirror. No CPU write is
    // flagged on a destination, only the gather kernel writes its buffer.
    for (const [name, a] of Object.entries(geometry.attributes)) {
      if (!(a instanceof T.InterleavedBufferAttribute)) continue
      const target =
        a.data === center.data ? outputRows : a.data === materialSource ? outputMaterials : undefined
      if (target)
        geometry.setAttribute(
          name,
          new T.InterleavedBufferAttribute(target, a.itemSize, a.offset, a.normalized),
        )
    }
    geometry.setAttribute('fxScale', outputScale)

    const params = new Uint32Array(12)
    const view = new Float32Array(params.buffer, 16)
    let initial: GPUBindGroup | undefined, final: GPUBindGroup | undefined

    function run(count: number, camera: Float32Array | undefined, keys: SortKeys | undefined) {
      if (disposed) throw Error('Disposed particle sort buffers')
      if (!Number.isSafeInteger(count) || count <= 0 || count > capacity)
        throw RangeError('Invalid particle sort count')
      if (!initial || !final) {
        const src = resident(writable)
        // Camera modes don't use the scalar binding. A second read-only
        // view of the source avoids a dedicated dummy allocation.
        initial = bind(shaders.input, [src, custom ?? src])
        const streams = [src, resident(originalScale), rowsGPU, scaleGPU]
        if (sources && materialsGPU) streams.push(sources, materialsGPU)
        final = bind(shaders.draw, streams)
      }
      if (custom) {
        if (!keys || keys.length < count) throw RangeError('Missing particle sort attribute')
        device.queue.writeBuffer(custom, 0, keys.buffer as ArrayBuffer, keys.byteOffset, count * 4)
      } else {
        if (!camera) throw TypeError('Missing particle sort camera')
        view.set(camera)
      }
      if (sidecar && materialSource && sources) {
        for (const { start, count } of materialSource.updateRanges)
          device.queue.writeBuffer(sources, start * 4, sidecar.data.buffer, start * 4, count * 4)
        materialSource.clearUpdateRanges()
      }
      params[0] = count
      params[1] = sort.by === 'depth' ? 0 : sort.by === 'distance' ? 1 : keys instanceof Uint32Array ? 3 : 2
      params[2] = sort.order === 'ascending' ? 0 : 1
      params[3] = components
      device.queue.writeBuffer(config, 0, params)
      const live = particleSortCost(sort, count, components)
      const groups = Math.ceil(2 ** Math.ceil(Math.log2(count)) / sortBlock)
      const encoder = device.createCommandEncoder({ label: 'VFX sort | order and gather' })
      const pass = encoder.beginComputePass()
      pass.setPipeline(shaders.initialize)
      pass.setBindGroup(0, control, [0])
      pass.setBindGroup(1, initial)
      pass.dispatchWorkgroups(groups)
      for (let i = 0; i < live.dispatches - 2; i++) {
        pass.setPipeline(passes[i])
        pass.setBindGroup(0, control, [i * 256])
        pass.dispatchWorkgroups(groups)
      }
      pass.setPipeline(shaders.gather)
      pass.setBindGroup(0, control, [0])
      pass.setBindGroup(1, final)
      pass.dispatchWorkgroups(Math.ceil(count / (sortBlock / 2)))
      pass.end()
      device.queue.submit([encoder.finish()])
      return live
    }
    return { run, dispose, deviceBytes: plan.deviceBytes }
  } catch (error) {
    dispose()
    throw error
  }
}
