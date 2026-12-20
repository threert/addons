import { nativeBackend } from './backend.ts'
import * as T from 'three/webgpu'
import { Fn, attribute, instanceIndex, storage, uint } from 'three/tsl'
import type { EmitterProfile, MaterialProgramSpec } from '../types.ts'
import { evaluate, type Curve } from '../model.ts'
import {
  executionLimitKeys,
  instanceStride,
  planEmitter,
  workgroupSize,
  type ExecutionCapabilities,
  type ExecutionMode,
} from '../execution/index.ts'
import { width, type CurveTable } from './curves.ts'

export interface AttributeOptions {
  renderer?: T.WebGPURenderer
  mode?: ExecutionMode
  capacity: number
  vertices: number
  profile: EmitterProfile
  material?: MaterialProgramSpec
  bindingTextures?: number
  curves: CurveTable
  geometry: T.InstancedBufferGeometry
  position: T.Node<'vec4'>
  config: T.Node<'vec4'>
}

export function deviceCapabilities(renderer?: T.WebGPURenderer): Partial<ExecutionCapabilities> {
  if (!renderer?.initialized) return { compute: false }
  const backend = nativeBackend(renderer)
  if (!backend) return { webgpu: false, compute: false }
  const { limits } = backend.device
  // GPUSupportedLimits exposes its fields via prototype getters. An object
  // spread would silently lose them. Never retain the device in a report.
  const snapshot: Partial<Record<(typeof executionLimitKeys)[number], number>> = {}
  for (const key of executionLimitKeys) {
    const value = limits[key]
    if (value !== undefined) snapshot[key] = value
  }
  return { webgpu: true, compute: true, ...snapshot }
}

// CPU evaluation shares the same compact, single-precision source keys as both
// shader paths. Decode a whole atlas once, including rows from pooled emitters.
const decoded = new WeakMap<CurveTable, { version: number; keys: Curve[] }>()
function curvesOf(table: CurveTable) {
  const version = table.image.version
  const cached = decoded.get(table)
  if (cached?.version === version) return cached.keys
  const keys: Curve[] = [],
    d = table.data
  for (let row = 0; row < d.length; row += width * 4) {
    const list: Curve = []
    for (let j = 1; j <= d[row]; j++) {
      const i = row + j * 4
      list.push(d[row + 1] ? [d[i], d[i + 1], d[i + 2], d[i + 3]] : [d[i], d[i + 1]])
    }
    if (!list.length) list.push([0, d[row + 2]])
    keys.push(list)
  }
  decoded.set(table, { version, keys })
  return keys
}

// An interleaved stream normally lives until its geometry is disposed. A
// compute job can allocate it before Three sees the first draw, so attach
// BufferAttribute's public identity and disposal hooks to the same owner.
// The delegate wraps the existing typed array, without another GPU allocation.
function computeStream(stream: T.InterleavedBuffer) {
  const life = new T.BufferAttribute(stream.array, instanceStride)
  Object.assign(stream, {
    id: life.id,
    name: 'VFX | particle instances',
    isBufferAttribute: true,
    addEventListener: life.addEventListener.bind(life),
    removeEventListener: life.removeEventListener.bind(life),
    dispose: () => life.dispose(),
  })
  return stream as unknown as T.BufferAttribute
}

export function createAttributes(o: AttributeOptions) {
  const { renderer, profile, config, position, curves, capacity, geometry } = o
  const capabilities = deviceCapabilities(renderer)
  const plan = planEmitter(profile, {
    capacity,
    vertices: o.vertices,
    mode: o.mode,
    capabilities,
    material: o.material,
    bindingTextures: o.bindingTextures,
    curveRows: curves.image.image.height,
  })
  const stats = { dispatches: 0, workgroups: 0, uploads: 0, bytes: 0, skips: 0 }
  let writable: T.BufferAttribute | undefined
  let disposed = false,
    version = -1,
    previous = 0

  function materialize() {
    const gpu = plan.path === 'compute'
    const scale = gpu
      ? new T.StorageInstancedBufferAttribute(capacity, 4)
      : new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.StreamDrawUsage)
    scale.name = 'VFX | opacity and size'
    geometry.setAttribute('fxScale', scale)
    const dispose = () => scale.dispose()
    const result = { scale: attribute('fxScale', 'vec4') }
    if (gpu) {
      const center = geometry.getAttribute('fxCenter')
      if (
        !(center instanceof T.InterleavedBufferAttribute) ||
        center.data.stride !== instanceStride ||
        center.data.count !== capacity ||
        center.offset !== 0
      )
        throw Error('Expected the native interleaved particle stream')
      // Three caches vertex and storage buffers by their backing array owner.
      // Bind the interleaved stream as six vec4 values per instance so compute
      // sees the same upload that supplies the vertex draw.
      const stream = (writable = computeStream(center.data))
      const input = storage(stream, 'vec4', capacity * 6).toReadOnly()
      const output = storage(scale, 'vec4', capacity)
      const pass = Fn(() => {
        const index = instanceIndex.mul(uint(6))
        const t = input.element(index).w,
          row = input.element(index.add(uint(5))).x
        output.element(instanceIndex).assign(curves.read(row, t))
      })().compute(capacity, [workgroupSize])
      pass.name = 'VFX | evaluate opacity and size'
      return {
        ...result,
        dispose() {
          pass.dispose()
          stream.dispose()
          dispose()
        },
        run(data: Float32Array, count: number) {
          if (stream.array !== data) throw Error('Compute input must alias the draw stream')
          pass.count = count
          renderer!.compute(pass)
          stats.dispatches++
          stats.workgroups += Math.ceil(count / workgroupSize)
        },
      }
    }
    return {
      ...result,
      dispose,
      run(data: Float32Array, count: number) {
        const keys = curvesOf(curves)
        for (let i = 0; i < count; i++) {
          const k = instanceStride * i,
            row = data[k + 20],
            t = data[k + 3]
          for (let j = 0; j < 4; j++) scale.array[i * 4 + j] = evaluate(keys[row + j], t)
        }
        scale.clearUpdateRanges()
        scale.addUpdateRange(0, count * 4)
        scale.needsUpdate = true
        stats.uploads++
        stats.bytes += count * 16
      },
    }
  }

  const prepared = plan.path === 'vertex' ? undefined : materialize()
  const scale = prepared?.scale ?? curves.read(config.x, position.w).toVar()
  function commit(data: Float32Array, count: number, changed = true) {
    if (disposed) throw Error('Disposed particle attributes')
    if (!Number.isSafeInteger(count) || count < 0 || count > capacity || data.length < count * instanceStride)
      throw RangeError('Invalid particle attribute count')
    if (!count) {
      previous = 0
      return
    }
    if (prepared) {
      if (!changed && count === previous && version === curves.image.version) {
        stats.skips++
        return
      }
      prepared.run(data, count)
    }
    previous = count
    version = curves.image.version
  }
  function dispose() {
    if (disposed) return
    disposed = true
    prepared?.dispose()
  }
  function abort() {
    previous = 0
    version = -1
  }
  return { scale, plan, stats, commit, abort, dispose, writable }
}
export type AttributeKernel = ReturnType<typeof createAttributes>
