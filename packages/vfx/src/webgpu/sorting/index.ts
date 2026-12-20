import type * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { instanceStride } from '../../execution/index.ts'
import { createParticleOrder, type SortKeys } from '../../sorting/index.ts'
import type { DataRow, ParticleSort } from '../../types.ts'
import type { Batch } from '../output.ts'
import { createDeviceSort } from './device.ts'

export function sortingCounters() {
  return { cpu: 0, compute: 0, groups: 0, dispatches: 0, workgroups: 0, uploadedBytes: 0, deviceBytes: 0 }
}
type Counters = ReturnType<typeof sortingCounters>

function syncWorld(node: T.Object3D) {
  if (node.parent) syncWorld(node.parent)
  node.updateWorldMatrix(false, false, true)
}

export function sortView(camera: T.Camera | undefined) {
  const path = '/frame/sortCamera'
  check(
    camera?.isCamera === true &&
      camera.matrixWorld?.elements?.length === 16 &&
      camera.matrixWorldInverse?.elements?.length === 16 &&
      typeof camera.matrixWorld.determinant === 'function' &&
      typeof camera.updateWorldMatrix === 'function',
    path,
    'expected a sort camera or a first view for depth or distance sorting',
  )
  // A camera or intermediate rig can have a static local matrix below a
  // moving parent. Use the same positive eye axis as Three's view matrix.
  syncWorld(camera)
  const m = camera.matrixWorld.elements,
    v = camera.matrixWorldInverse.elements
  const result = new Float32Array([m[12], m[13], m[14], 0, -v[2], -v[6], -v[10], 0])
  const determinant = camera.matrixWorld.determinant()
  check(
    Number.isFinite(determinant) &&
      determinant !== 0 &&
      result.every(Number.isFinite) &&
      m.every(Number.isFinite) &&
      v.every(Number.isFinite) &&
      Math.hypot(result[4], result[5], result[6]) > 0,
    path,
    'expected a finite, nonsingular camera transform',
  )
  return result
}

function measure(
  data: Float32Array,
  keys: Float32Array,
  count: number,
  view: Float32Array,
  distance: boolean,
) {
  const f = Math.fround
  for (let i = 0; i < count; i++) {
    const j = i * instanceStride
    const x = f(data[j] - view[0]),
      y = f(data[j + 1] - view[1]),
      z = f(data[j + 2] - view[2])
    keys[i] = distance
      ? f(f(x * x) + f(y * y)) + f(z * z)
      : f(f(x * view[4]) + f(y * view[5])) + f(z * view[6])
  }
}

// Apply each disjoint cycle once. A single row of scratch moves both
// streams together without allocating a second host copy of either pool.
function permute(batch: Batch, order: Uint32Array, row: Float32Array) {
  const { data, sidecar } = batch
  const width = sidecar?.components ?? 0,
    material = sidecar?.data
  let changed = false
  for (let i = 0; i < order.length; i++) {
    if (order[i] === i) continue
    changed = true
    for (let k = 0; k < instanceStride; k++) row[k] = data[i * instanceStride + k]
    if (material) for (let k = 0; k < width; k++) row[instanceStride + k] = material[i * width + k]
    let j = i
    while (order[j] !== i) {
      const source = order[j]
      data.copyWithin(j * instanceStride, source * instanceStride, (source + 1) * instanceStride)
      material?.copyWithin(j * width, source * width, (source + 1) * width)
      order[j] = j
      j = source
    }
    order[j] = j
    for (let k = 0; k < instanceStride; k++) data[j * instanceStride + k] = row[k]
    if (material) for (let k = 0; k < width; k++) material[j * width + k] = row[instanceStride + k]
  }
  if (changed) sidecar?.invalidate()
  return changed
}

export function createBatchSort(
  batch: Batch,
  sort: ParticleSort,
  uint: boolean,
  renderer?: T.WebGPURenderer,
) {
  let geometry: T.InstancedBufferGeometry | undefined
  let keys: SortKeys | undefined
  let cpu: ReturnType<typeof createParticleOrder> | undefined
  let gpu: ReturnType<typeof createDeviceSort> | undefined
  const row = new Float32Array(instanceStride + (batch.sidecar?.components ?? 0))
  function dispose() {
    gpu?.dispose()
    geometry = gpu = cpu = keys = undefined
  }
  function resize() {
    if (batch.mesh.geometry === geometry) return
    // The previous geometry has already been released by the batch.
    dispose()
    if (batch.plan.path === 'compute') {
      if (!renderer) throw Error('Missing renderer for particle compute sort')
      gpu = createDeviceSort(renderer, batch, sort)
    } else cpu = createParticleOrder(batch.capacity)
    if (cpu || sort.by === 'attribute')
      keys = uint ? new Uint32Array(batch.capacity) : new Float32Array(batch.capacity)
    geometry = batch.mesh.geometry
  }
  function write(i: number, attributes?: DataRow) {
    if (sort.by !== 'attribute') return
    const value = attributes?.[sort.attribute]
    check(
      typeof value === 'number' &&
        (uint
          ? Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff
          : Number.isFinite(Math.fround(value))),
      '/frame/data',
      'missing or invalid particle sort attribute ' + sort.attribute,
    )
    keys![i] = value
  }
  function commit(count: number, dirty: boolean, view: Float32Array | undefined, stats: Counters) {
    if (gpu) stats.deviceBytes += gpu.deviceBytes
    if (!count) {
      batch.commit(0, dirty)
      return
    }
    stats.groups++
    if (gpu) {
      batch.commit(count, dirty)
      const cost = gpu.run(count, view, keys)
      stats.compute += count
      stats.dispatches += cost.dispatches
      stats.workgroups += cost.workgroups
      stats.uploadedBytes += cost.uploadedBytes
    } else {
      if (sort.by !== 'attribute')
        measure(batch.data, keys as Float32Array, count, view!, sort.by === 'distance')
      const order = cpu!(keys!.subarray(0, count), sort.order)
      batch.motion?.permute(order)
      const moved = permute(batch, order, row)
      batch.commit(count, dirty || moved)
      stats.cpu += count
    }
  }
  return { sort, write, resize, commit, dispose }
}
export type BatchSort = ReturnType<typeof createBatchSort>
