/// <reference types="@webgpu/types" />
import {
  Box3,
  BufferGeometry,
  IndirectStorageBufferAttribute,
  Mesh,
  MeshPhysicalNodeMaterial,
  Sphere,
  StorageBufferAttribute,
  Vector3,
  type Material,
  type WebGPURenderer,
} from 'three/webgpu'
import { attribute, mix, vec3 } from 'three/tsl'
import type { VolumeField } from '../volume/march.ts'
import {
  checkedLevel,
  planIsoSurface,
  type IsoSurfaceSettings,
  type IsoSurfacePlan,
  type IsoSurfaceGrid,
} from './plan.ts'
import { computeSurface, type IsoBuffers } from './compute.ts'

export {
  planIsoSurface,
  type IsoSurfaceChannel,
  type IsoSurfaceSettings,
  type IsoSurfacePlan,
  type IsoSurfaceGrid,
} from './plan.ts'

/** Texture-backed and procedural fields use the same normalized box coordinates.
 * The source owns its resources and must stay live on the extraction device. */
export type IsoSurfaceSource = VolumeField & IsoSurfaceGrid & { readonly disposed?: boolean }

export interface IsoSurfaceOptions {
  readonly definition?: IsoSurfaceSettings
  /** Borrowed. Requires ordinary position and normal attributes and no CPU index processing. */
  readonly material?: Material
}
export interface IsoSurface {
  readonly plan: IsoSurfacePlan
  readonly mesh: Mesh<BufferGeometry, Material>
  readonly level: number
  readonly disposed: boolean
  /** Refresh after updating the field. A level change reuses all pipelines and buffers. */
  update(level?: number): void
  dispose(): void
}

/** Read the trilinearly reconstructed RGBA sample on the extracted surface. */
export function isoSurfaceChannels() {
  const s = attribute('isoField', 'vec4')
  return { density: s.r, temperature: s.g, emission: s.b, solid: s.a }
}

/** A dielectric with a thermal emissive tracer. The host supplies scene lighting. */
export function createIsoSurfaceMaterial() {
  const material = new MeshPhysicalNodeMaterial()
  const { temperature, emission, solid } = isoSurfaceChannels()
  material.name = 'Isosurface'
  material.ior = 1.333
  material.roughness = 0.22
  const heat = mix(vec3(1, 0.18, 0.04), vec3(1, 0.95, 0.82), temperature.saturate())
  material.emissiveNode = heat.mul(emission.clamp(0, 65504)).mul(solid.saturate().oneMinus())
  return material
}

// A compute binding alone creates a storage/vertex buffer. Allocate the
// shared index attribute with index usage before submitting the first kernel.
interface Backend {
  isWebGPUBackend: boolean
  device: GPUDevice
  createIndexAttribute(attribute: StorageBufferAttribute): void
  has(attribute: StorageBufferAttribute): boolean
  get(attribute: StorageBufferAttribute): { buffer?: GPUBuffer }
  destroyAttribute(attribute: StorageBufferAttribute): void
}

function validateDevice(backend: Backend, plan: IsoSurfacePlan) {
  if (!backend?.isWebGPUBackend || !backend.device || typeof backend.createIndexAttribute !== 'function')
    throw new TypeError('Expected a WebGPU renderer supporting storage indices')
  const limits = backend.device.limits
  if (
    plan.largestBufferBytes > Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) ||
    limits.maxStorageBuffersPerShaderStage < 6 ||
    limits.maxComputeWorkgroupSizeX < 64 ||
    limits.maxComputeInvocationsPerWorkgroup < 64 ||
    Math.ceil(plan.cells / 64) > limits.maxComputeWorkgroupsPerDimension
  )
    throw new RangeError('Isosurface exceeds device limits. Reduce the sample resolution.')
}

function allocate(plan: IsoSurfacePlan): IsoBuffers {
  const buffers = {
    samples: new StorageBufferAttribute(plan.samples, 4),
    position: new StorageBufferAttribute(plan.cells, 4),
    normal: new StorageBufferAttribute(plan.cells, 4),
    field: new StorageBufferAttribute(plan.cells, 4),
    index: new StorageBufferAttribute(new Uint32Array(plan.maxIndices), 1),
    command: new IndirectStorageBufferAttribute(new Uint32Array(5), 1),
  }
  for (const [key, buffer] of Object.entries(buffers)) buffer.name = 'Isosurface | ' + key
  return buffers
}

function watch(device: GPUDevice, surface: IsoSurface) {
  const ref = new WeakRef(surface)
  void device.lost.then(() => ref.deref()?.dispose())
}

/** Extract immediately, then update explicitly after changes to the source.
 * Each update samples the lattice once and connects dual vertices in a second
 * dispatch. One indexed indirect draw consumes the result without readback.
 * A single vertex per cell can merge disconnected sheets in ambiguous cells.
 * Geometry is GPU resident. The CPU arrays are allocation templates and
 * cannot be used for raycasts, wireframe conversion or geometry export. */
export async function createIsoSurface(
  renderer: WebGPURenderer,
  source: IsoSurfaceSource,
  options: IsoSurfaceOptions = {},
): Promise<IsoSurface> {
  const plan = planIsoSurface(source, options.definition)
  if (typeof source.sample !== 'function' || source.disposed)
    throw new TypeError('Expected a live VolumeField')
  const borrowed = options.material
  if (borrowed !== undefined && !borrowed?.isMaterial) throw new TypeError('Expected a material')
  if (borrowed && 'wireframe' in borrowed && borrowed.wireframe)
    throw new TypeError('Wireframe conversion requires CPU indices')
  if (!renderer.initialized) await renderer.init()
  const backend = renderer.backend as unknown as Backend
  validateDevice(backend, plan)
  const buffers = allocate(plan)
  const { commands, level } = computeSurface(source, plan, buffers)
  const geometry = new BufferGeometry()
  const material = borrowed ?? createIsoSurfaceMaterial()
  const mesh = new Mesh(geometry, material)
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    mesh.visible = false
    mesh.removeFromParent()
    for (const command of commands) command.dispose()
    geometry.dispose()
    for (const attribute of Object.values(buffers)) {
      attribute.dispose()
      // Before the first compute submission the preallocated index may not
      // yet have a renderer-managed disposal listener.
      if (backend.has(attribute) && backend.get(attribute).buffer) backend.destroyAttribute(attribute)
    }
    if (!borrowed) material.dispose()
  }
  function update(next = level.value) {
    if (disposed) throw new Error('Isosurface disposed')
    if (source.disposed) throw new Error('Volume field disposed')
    level.value = checkedLevel(next)
    renderer.compute(commands)
  }
  try {
    geometry.setAttribute('position', buffers.position)
    geometry.setAttribute('normal', buffers.normal)
    geometry.setAttribute('isoField', buffers.field)
    geometry.setIndex(buffers.index)
    geometry.setIndirect(buffers.command)
    geometry.boundingBox = new Box3(new Vector3(...plan.min), new Vector3(...plan.max))
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere())
    mesh.name = 'Isosurface'
    mesh.raycast = () => {}
    const { device } = backend
    device.pushErrorScope('validation')
    device.pushErrorScope('out-of-memory')
    let errors: (GPUError | null)[]
    try {
      backend.createIndexAttribute(buffers.index)
      update()
    } finally {
      errors = await Promise.all([device.popErrorScope(), device.popErrorScope()])
    }
    for (const failure of errors) if (failure) throw new Error('Isosurface: ' + failure.message)
    const surface = {
      plan,
      mesh,
      get level() {
        return level.value
      },
      get disposed() {
        return disposed
      },
      update,
      dispose,
    }
    watch(device, surface)
    return surface
  } catch (error) {
    dispose()
    throw error
  }
}
