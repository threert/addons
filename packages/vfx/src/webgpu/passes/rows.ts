import * as T from 'three/webgpu'
import { instanceIndex, storage } from 'three/tsl'
import { check } from '../../error.ts'
import { trailFrame, trailHeader, trailPoint, trailPoints, trailStride } from '../../execution/trails.ts'
import { storageBackend } from '../backend.ts'
import { restoreRevision } from '../cache/revision.ts'
import type { ParticleMotion, PoolMotion } from './particles.ts'
import { releaseDrawResources } from '../release.ts'

/** Stable compaction keeps the pool in ascending (batch,index) order. Match
 * against the previous *presentation*, including when the host took several
 * simulation steps or changed only the per-view visibility permutation. */
const source = `
@group(0) @binding(0) var<storage,read> particles:array<u32>;
@group(0) @binding(1) var<storage,read> indirect:array<u32>;
@group(0) @binding(2) var<storage,read_write> previous:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> lookup:array<u32>;
@group(0) @binding(4) var<uniform> layoutInfo:vec4u;
fn rowCount()->u32 {
  return select(indirect[1],layoutInfo.z,layoutInfo.z>0u);
}
fn identity(row:u32)->vec2u{
  if(layoutInfo.z>0u){
    // Point sequences increase on append, including after the slot was
    // reused. Pruning and coarsening preserve the order of surviving keys.
    let slot=row/${trailPoints}u;
    let point=row%${trailPoints}u;
    let start=${4 * trailFrame}u+slot*${4 * trailStride}u;
    let count=u32(bitcast<f32>(particles[start+4u]));
    let sequence=particles[start+${4 * (trailHeader + trailPoint) - 1}u+point*${4 * trailPoint}u];
    return vec2u(slot,select(0xffffffffu,sequence,point<count));
  }
  let i=row*layoutInfo.x+layoutInfo.y;
  return vec2u(particles[i],particles[i+1u]);
}
@compute @workgroup_size(64)
fn matchRows(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=rowCount()){return;}
  let key=identity(id.x);
  var lo=1u;
  var hi=previous[0].x+1u;
  var found=0u;
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    let v=previous[mid];
    if(all(v==key)){found=mid;break;}
    if(v.x<key.x||(v.x==key.x&&v.y<key.y)){lo=mid+1u;}
    else{hi=mid;}
  }
  lookup[id.x]=found;
}
@compute @workgroup_size(64)
fn snapshotRows(@builtin(global_invocation_id) id:vec3u){
  if(id.x==0u){previous[0]=vec2u(rowCount(),0u);}
  if(id.x<rowCount()){previous[id.x+1u]=identity(id.x);}
}`
function pipelines(device: GPUDevice) {
  const entries: GPUBindGroupLayoutEntry[] = [
    'read-only-storage',
    'read-only-storage',
    'storage',
    'storage',
    'uniform',
  ].map((type, binding) => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type: type as GPUBufferBindingType },
  }))
  const group = device.createBindGroupLayout({ entries })
  const module = device.createShaderModule({ label: 'VFX particle history | row identities', code: source })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] })
  const make = (entryPoint: string) =>
    device.createComputePipeline({ layout, compute: { module, entryPoint } })
  return { group, match: make('matchRows'), snapshot: make('snapshotRows') }
}
const cached = new WeakMap<GPUDevice, ReturnType<typeof pipelines>>()

function deviceRows(device: GPUDevice, p: PoolMotion, lookup: GPUBuffer, history?: GPUBuffer) {
  const { pool } = p,
    { layout, buffers } = pool,
    capacity = p.trail?.capacity ?? pool.capacity
  check(!p.trail || history, '/frame/particleMotion', 'missing retained trail storage')
  const shaders = cached.get(device) ?? pipelines(device)
  cached.set(device, shaders)
  const previous = device.createBuffer({
    label: 'VFX particle history | id pairs',
    size: (capacity + 1) * 8,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  })
  let params: GPUBuffer | undefined
  function dispose() {
    previous.destroy()
    params?.destroy()
  }
  try {
    params = device.createBuffer({
      label: 'VFX particle history | row layout',
      size: 16,
      usage: GPUBufferUsage.UNIFORM,
      mappedAtCreation: true,
    })
    new Uint32Array(params.getMappedRange()).set([
      layout.stride / 4,
      layout.identity / 4,
      p.trail?.capacity ?? 0,
    ])
    params.unmap()
    const group = device.createBindGroup({
      layout: shaders.group,
      entries: [history ?? buffers.particles, buffers.indirect, previous, lookup, params].map(
        (buffer, binding) => ({ binding, resource: { buffer } }),
      ),
    })
    let time = -Infinity,
      revision = restoreRevision(pool)
    function prepare() {
      check(!pool.disposed, '/frame/particleMotion', 'disposed particle pool')
      const now = restoreRevision(pool)
      const cmd = device.createCommandEncoder({ label: 'VFX particle history | pair and record' })
      if (pool.time < time || now !== revision) cmd.clearBuffer(previous, 0, 8)
      time = pool.time
      revision = now
      // Distinct dispatches provide the required read-before-write boundary.
      const pass = cmd.beginComputePass()
      pass.setBindGroup(0, group)
      pass.setPipeline(shaders.match)
      pass.dispatchWorkgroups(Math.ceil(capacity / 64))
      pass.setPipeline(shaders.snapshot)
      pass.dispatchWorkgroups(Math.ceil(capacity / 64))
      pass.end()
      device.queue.submit([cmd.finish()])
    }
    return { dispose, prepare }
  } catch (error) {
    dispose()
    throw error
  }
}

function hostRows(
  device: GPUDevice,
  p: Extract<ParticleMotion, { ids: Float64Array }>,
  lookup: GPUBuffer,
  data: Uint32Array<ArrayBuffer>,
) {
  let last = new Map<number, number>(),
    next = new Map<number, number>()
  function prepare(count: number) {
    for (let i = 0; i < count; i++) {
      const id = p.ids[i]
      check(id > 0 && !next.has(id), '/frame/particleMotion', 'expected a unique submitted particle identity')
      data[i] = last.get(id) ?? 0
      next.set(id, i + 1)
    }
    if (count) device.queue.writeBuffer(lookup, 0, data, 0, count)
    const previous = last
    last = next
    next = previous
    next.clear()
  }
  return {
    prepare,
    dispose() {
      last.clear()
      next.clear()
    },
  }
}

export function rowHistory(renderer: T.WebGPURenderer, p: ParticleMotion, capacity: number) {
  const backend = storageBackend(renderer)
  check(backend, '/passes/renderer', 'expected WebGPU storage buffers')
  const data = new Uint32Array(capacity)
  const attribute = new T.StorageBufferAttribute(data, 1)
  attribute.name = 'VFX particle history | previous row'
  const table = storage(attribute, 'uint', capacity).toReadOnly()
  function lookup(canonical: T.Node<'uint'> = instanceIndex) {
    return { canonical, previous: table.element(canonical) }
  }
  let mapping: ReturnType<typeof deviceRows> | ReturnType<typeof hostRows> | undefined
  function dispose() {
    releaseDrawResources([
      mapping,
      attribute,
      () => {
        if (backend!.has(attribute) && backend!.get(attribute).buffer) backend!.destroyAttribute(attribute)
      },
    ])
  }
  try {
    backend.createStorageAttribute(attribute)
    const buffer = backend.get(attribute).buffer
    check(buffer, '/frame/particleMotion', 'missing storage allocation')
    mapping =
      'pool' in p
        ? deviceRows(backend.device, p, buffer, p.trail && backend.get(p.trail.history).buffer)
        : hostRows(backend.device, p, buffer, data)
    const native = 'pool' in p
    // Sibling outputs each have their own atlas and ordering, but share
    // exactly one row lookup for their common canonical live population.
    return {
      lookup,
      dispose,
      native,
      used: false,
      uploadedBytes: 0,
      prepare(count: number) {
        if (this.used) return
        mapping!.prepare(count)
        this.used = true
        this.uploadedBytes = native ? 0 : count * 4
      },
    }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
export type RowHistory = ReturnType<typeof rowHistory>
