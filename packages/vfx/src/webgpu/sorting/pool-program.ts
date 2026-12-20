import { check } from '../../error.ts'
import { mergeStride, type poolOrderCost } from '../../sorting/pool.ts'
import { checked } from '../pool/device.ts'
import { direct, ordered } from './pool-shader.ts'
import { compactSelection } from './pool-select.ts'

type Cost = ReturnType<typeof poolOrderCost>
export const label = 'VFX pool order | '

export function checkOrderLimits(limits: GPUSupportedLimits, capacity: number, cost: Cost) {
  const p = '/poolOrder/device'
  const mapped = cost.workgroupStorage !== 0
  const uniforms = cost.buffers[4] ? 2 : 1
  const width = mapped ? 64 : 1
  check(
    limits.maxStorageBuffersPerShaderStage >= cost.storageBuffers &&
      limits.maxBindingsPerBindGroup >= cost.storageBuffers + uniforms &&
      limits.maxBindGroups >= 1,
    p,
    'insufficient order bindings',
  )
  check(
    limits.maxUniformBuffersPerShaderStage >= uniforms &&
      limits.maxUniformBufferBindingSize >= cost.uploadedBytes,
    p,
    'insufficient order uniforms',
  )
  if (uniforms === 2)
    check(
      limits.maxDynamicUniformBuffersPerPipelineLayout >= 1 &&
        mergeStride % limits.minUniformBufferOffsetAlignment === 0,
      p,
      'unsupported dynamic merge uniform',
    )
  check(
    limits.maxComputeInvocationsPerWorkgroup >= width &&
      limits.maxComputeWorkgroupSizeX >= width &&
      limits.maxComputeWorkgroupStorageSize >= cost.workgroupStorage &&
      limits.maxComputeWorkgroupsPerDimension >= (mapped ? Math.ceil(capacity / width) : 1),
    p,
    'particle order workgroups exceed device limits',
  )
  for (const [i, size] of cost.buffers.entries())
    check(
      size <= limits.maxBufferSize && (i === 1 || i === 4 || size <= limits.maxStorageBufferBindingSize),
      p + '/buffers/' + i,
      'buffer exceeds device limits',
    )
}

async function compile(device: GPUDevice, code: string, mapped: boolean, compact: boolean) {
  const module = await checked(device, () => device.createShaderModule({ label: label + 'kernel', code }))
  const problems = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (problems.length) throw Error(problems.map(m => 'WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  const types: GPUBufferBindingType[] = ['uniform', 'read-only-storage', 'storage']
  if (mapped) types.push('read-only-storage', 'storage', 'storage')
  if (mapped && !compact) types.push('uniform')
  const group = await checked(device, () =>
    device.createBindGroupLayout({
      label: label + 'streams',
      entries: types.map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type, hasDynamicOffset: binding === 6 },
      })),
    }),
  )
  const layout = await checked(device, () => device.createPipelineLayout({ bindGroupLayouts: [group] }))
  const names = compact
    ? ['selectMeshes', 'scanMeshes', 'emitMeshes']
    : mapped
      ? ['initialize', 'crossBlock', 'finishBlock', 'emitOrder']
      : ['restrictDraw']
  const programs = await checked(device, () =>
    Promise.all(
      names.map(entryPoint =>
        device.createComputePipelineAsync({
          label: label + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    ),
  )
  return { programs, group }
}

// A transformed center can specialize the source. Limit inactive variants
// per device and drop failed entries so a rejected shader can be retried.
const cache = new WeakMap<GPUDevice, Map<string, ReturnType<typeof compile>>>()
export function orderPrograms(
  device: GPUDevice,
  center: string | undefined,
  cull: boolean,
  selection = false,
  compact = false,
) {
  const code =
    center === undefined
      ? direct
      : compact
        ? compactSelection(center, cull)
        : ordered(center, cull, selection)
  let entries = cache.get(device)
  if (!entries) {
    entries = new Map()
    cache.set(device, entries)
  }
  const existing = entries.get(code)
  if (existing) return existing
  if (entries.size >= 64) entries.delete(entries.keys().next().value!)
  const pending = compile(device, code, center !== undefined, compact)
  entries.set(code, pending)
  void pending.catch(() => {
    if (entries.get(code) === pending) entries.delete(code)
  })
  return pending
}
