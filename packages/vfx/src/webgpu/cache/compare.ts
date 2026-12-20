import type { CacheLayout } from './layout.ts'
import { location, type BufferSource } from './location.ts'
import type { SimulationCacheDifference } from './types.ts'

// Collect the earliest differing address before fetching its bit patterns.
// Concurrent workgroups never race to write the value for a moving minimum.
const code = `
struct Job { start:u32, size:u32, index:u32, padding:u32 }
struct Difference { count:atomic<u32>, first:atomic<u32>, before:u32, after:u32 }
@group(0) @binding(0) var<storage,read> reference:array<u32>;
@group(0) @binding(1) var<storage,read> observed:array<u32>;
@group(0) @binding(2) var<storage,read_write> result:array<Difference>;
@group(0) @binding(3) var<uniform> job:Job;
@compute @workgroup_size(64)
fn compare(@builtin(global_invocation_id) id:vec3u,@builtin(num_workgroups) groups:vec3u){
  var count=0u;
  var first=0u;
  for(var i=id.x;i<job.size;i+=groups.x*64u){
    let at=job.start+i;
    if(reference[at]!=observed[at]){
      count++;
      first=max(first,0xffffffffu-i);
    }
  }
  if(count!=0u){
    atomicAdd(&result[job.index].count,count);
    atomicMax(&result[job.index].first,first);
  }
}
@compute @workgroup_size(1)
fn detail(){
  let first=atomicLoad(&result[job.index].first);
  if(first!=0u){
    let at=job.start+(0xffffffffu-first);
    result[job.index].before=reference[at];
    result[job.index].after=observed[at];
  }
}`

type Allocate = (label: string, size: number, usage: GPUBufferUsageFlags, mapped?: boolean) => GPUBuffer

export async function prepareComparison(
  device: GPUDevice,
  plan: CacheLayout,
  sources: readonly BufferSource[],
  allocate: Allocate,
) {
  const table = allocate('comparison jobs', plan.jobBytes, GPUBufferUsage.UNIFORM, true)
  const values = new Uint32Array(table.getMappedRange())
  for (const [i, r] of plan.regions.entries())
    values.set([r.offset / 4, r.size / 4, i], (i * plan.jobStride) / 4)
  table.unmap()
  const result = allocate(
    'differences',
    plan.resultBytes,
    GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
  )
  const module = device.createShaderModule({ label: 'VFX cache | compare', code })
  const visibility = GPUShaderStage.COMPUTE
  const group = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility, buffer: { type: 'storage' } },
      { binding: 3, visibility, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 } },
    ],
  })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] })
  const pipelines = await Promise.all(
    ['compare', 'detail'].map(entryPoint =>
      device.createComputePipelineAsync({
        label: 'VFX cache | ' + entryPoint,
        layout,
        compute: { module, entryPoint },
      }),
    ),
  )

  function compare(
    encoder: GPUCommandEncoder,
    stage: GPUBuffer,
    left: readonly GPUBuffer[],
    right: readonly GPUBuffer[],
  ) {
    const groups = left.map((buffer, i) =>
      device.createBindGroup({
        layout: group,
        entries: [
          { binding: 0, resource: { buffer } },
          { binding: 1, resource: { buffer: right[i] } },
          { binding: 2, resource: { buffer: result } },
          { binding: 3, resource: { buffer: table, size: 16 } },
        ],
      }),
    )
    encoder.clearBuffer(result)
    const pass = encoder.beginComputePass({ label: 'VFX cache | compare' })
    for (const [step, pipeline] of pipelines.entries()) {
      pass.setPipeline(pipeline)
      for (const [i, r] of plan.regions.entries()) {
        pass.setBindGroup(0, groups[r.page], [i * plan.jobStride])
        pass.dispatchWorkgroups(
          step ? 1 : Math.min(Math.ceil(r.size / 256), 256, device.limits.maxComputeWorkgroupsPerDimension),
        )
      }
    }
    pass.end()
    encoder.copyBufferToBuffer(result, 0, stage, 0, plan.resultBytes)
  }
  function decode(buffer: ArrayBuffer) {
    const values = new Uint32Array(buffer),
      differences: SimulationCacheDifference[] = []
    let changedWords = 0
    for (const [i, s] of sources.entries()) {
      const offset = i * 4,
        n = values[offset]
      if (!n) continue
      changedWords += n
      const expectedBits = values[offset + 2],
        actualBits = values[offset + 3]
      differences.push({
        ...location(s, 0xffff_ffff - values[offset + 1], expectedBits ^ actualBits),
        changedWords: n,
        expectedBits,
        actualBits,
      })
    }
    return { changedWords, differences }
  }
  return { compare, decode }
}
