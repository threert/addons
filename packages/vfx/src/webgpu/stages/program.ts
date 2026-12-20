import { check, child, fail } from '../../error.ts'
import { record } from '../../source.ts'
import type { PlannedSimulationStage, SimulationStagePlan } from '../../stages/index.ts'
import { checked } from '../pool/device.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import { stageShader, groupWidth } from './shader.ts'
import type { GpuStageKernels } from './types.ts'

/** Resolve all registry entries and device limits before creating a module.
 * A kernel can be reused with other resource names and compatible layouts. */
function source(stage: PlannedSimulationStage, kernels: GpuStageKernels) {
  const path = stage.pointer + '/kernel'
  const name = stage.kernel
  check(Object.hasOwn(kernels, name), path, 'unregistered simulation kernel ' + name)
  const entry = kernels[name]
  record(entry as unknown, path, ['iterate', 'reads', 'writes', 'body'])
  check(
    entry.iterate === stage.signature.iterate,
    path,
    'kernel ' + name + ' expected to iterate ' + stage.signature.iterate,
  )
  for (const mode of ['reads', 'writes'] as const) {
    const signature = stage.signature[mode]
    const supplied = mode === 'reads' && entry.reads === undefined ? [] : entry[mode]
    check(
      Array.isArray(supplied) &&
        supplied.length === signature.length &&
        signature.every((p, i) => p === supplied[i]),
      path,
      'kernel ' + name + ' must declare ' + mode + ' [' + signature.join(', ') + ']',
    )
  }
  const body = entry.body
  check(typeof body === 'string' && body.trim().length > 0, path, 'expected a registered WGSL kernel body')
  return body
}

async function pipeline(
  device: GPUDevice,
  stage: PlannedSimulationStage,
  shader: ReturnType<typeof stageShader>,
) {
  const label = 'VFX stage | ' + stage.id
  const visibility = GPUShaderStage.COMPUTE
  const entries: GPUBindGroupLayoutEntry[] = [
    { binding: 0, visibility, buffer: { type: 'uniform', minBindingSize: 16 } },
    { binding: 1, visibility, buffer: { type: 'uniform', minBindingSize: 16, hasDynamicOffset: true } },
  ]
  for (const [i, { write }] of shader.bindings.entries()) {
    entries.push({ binding: i + 2, visibility, buffer: { type: write ? 'storage' : 'read-only-storage' } })
  }
  const module = await checked(device, () => device.createShaderModule({ label, code: shader.code }))
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => 'WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  const group = await checked(device, () => device.createBindGroupLayout({ label, entries }))
  const program = await checked(device, () =>
    device.createComputePipelineAsync({
      label,
      layout: device.createPipelineLayout({ bindGroupLayouts: [group] }),
      compute: { module, entryPoint: 'main' },
    }),
  )
  return { group, pipeline: program }
}

// A prepared runtime can have many concurrent play slots. Share only the
// immutable native pipeline and its layout. Every data buffer stays private.
interface Shared {
  users: number
  ready: ReturnType<typeof pipeline>
}
const devices = new WeakMap<GPUDevice, Map<string, Shared>>()

export async function prepareStages(
  device: GPUDevice,
  pool: GpuParticlePool,
  plan: SimulationStagePlan,
  kernels: GpuStageKernels,
  pointer: string,
) {
  const limits = device.limits
  record(kernels, pointer + '/kernels')
  for (const [key, a] of Object.entries(plan.resources)) {
    check(
      a.bytesPerBank <= Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize),
      child(pointer + '/resources', key),
      'stage buffer exceeds the device size limit',
    )
  }
  check(
    limits.maxComputeWorkgroupSizeX >= groupWidth && limits.maxComputeInvocationsPerWorkgroup >= groupWidth,
    pointer,
    'device cannot dispatch ' + groupWidth + ' invocations per workgroup',
  )
  check(
    limits.maxDynamicUniformBuffersPerPipelineLayout >= 1 &&
      limits.maxUniformBuffersPerShaderStage >= 2 &&
      limits.maxUniformBufferBindingSize >= 16,
    pointer,
    'device lacks stage uniform bindings',
  )
  const max = limits.maxComputeWorkgroupsPerDimension
  const jobs = plan.sequence.map(stage => {
    const body = source(stage, kernels)
    check(
      stage.storageBindings <= limits.maxStorageBuffersPerShaderStage &&
        stage.storageBindings + 2 <= limits.maxBindingsPerBindGroup,
      stage.pointer,
      'stage exceeds device binding limits',
    )
    const count = stage.iterate === 'particles' ? pool.capacity : plan.resources[stage.iterate].length
    const total = Math.ceil(count / groupWidth),
      y = Math.ceil(total / max),
      x = Math.ceil(total / y)
    check(x > 0 && y <= max, stage.pointer + '/iterate', 'iteration exceeds device workgroup limits')
    const shader = stageShader(plan, stage, body, pool.layout, pool.capacity, x)
    return { stage, x, y, shader, body }
  })
  const cache = devices.get(device) ?? new Map<string, Shared>()
  if (!devices.has(device)) {
    devices.set(device, cache)
    void device.lost.then(() => cache.clear())
  }
  const acquired: string[] = []
  function release() {
    for (const code of acquired) {
      const entry = cache.get(code)
      if (entry && --entry.users === 0) cache.delete(code)
    }
    acquired.length = 0
  }
  try {
    const programs = await Promise.all(
      jobs.map(async ({ stage, x, y, shader }) => {
        let entry = cache.get(shader.code)
        if (!entry) {
          entry = { users: 0, ready: pipeline(device, stage, shader) }
          cache.set(shader.code, entry)
        }
        entry.users++
        acquired.push(shader.code)
        try {
          return { stage, x, y, bindings: shader.bindings, ...(await entry.ready) }
        } catch (error) {
          fail(
            stage.pointer + '/kernel',
            stage.kernel + ' failed to compile: ' + (error instanceof Error ? error.message : String(error)),
          )
        }
      }),
    )
    return { programs, release, bodies: jobs.map(job => job.body) }
  } catch (error) {
    release()
    throw error
  }
}
export type StageProgram = Awaited<ReturnType<typeof prepareStages>>['programs'][number]
