import { check, fail } from '../../error.ts'
import type { FluidPlan } from '../../fluid/index.ts'
import { checked } from '../pool/device.ts'
import { poolStates } from '../pool/state.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import { fluidShader, particleShader } from './shader.ts'

const root = '/fluid/device',
  label = 'VFX fluid | '
type Banks = Record<string, GPUBuffer[]>
export function validateDevice(plan: FluidPlan, limits: GPUSupportedLimits) {
  const n = Math.max(...plan.resolution)
  const storageBindings = plan.vorticityConfinement ? 8 : 7
  check(n <= limits.maxTextureDimension3D, root, '3D texture too large')
  check(Math.max(plan.controlBytes, plan.readbackBytes) <= limits.maxBufferSize, root, 'buffer too large')
  check(
    Math.max(plan.controlBytes, plan.cells * 32) <= limits.maxStorageBufferBindingSize,
    root,
    'storage binding too large',
  )
  check(
    limits.maxStorageBuffersPerShaderStage >= storageBindings &&
      limits.maxStorageTexturesPerShaderStage >= 1 &&
      limits.maxBindingsPerBindGroup >= storageBindings + 1 &&
      limits.maxComputeInvocationsPerWorkgroup >= 64 &&
      limits.maxComputeWorkgroupSizeX >= 64 &&
      limits.maxComputeWorkgroupSizeY >= 4 &&
      limits.maxComputeWorkgroupSizeZ >= 4 &&
      Math.ceil(n / 4) <= limits.maxComputeWorkgroupsPerDimension,
    root,
    'insufficient compute resources',
  )
}

export async function pipelines(device: GPUDevice, plan: FluidPlan) {
  async function module(name: string, code: string) {
    const shader = await checked(device, () => device.createShaderModule({ label: label + name, code }))
    const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === 'error')
    if (errors.length)
      fail(root, errors.map(m => 'WGSL ' + name + ' ' + m.lineNum + ': ' + m.message).join('\n'))
    return shader
  }
  const [field, particles] = await Promise.all([
    module('solver', fluidShader(plan)),
    module('particles', particleShader(plan)),
  ])
  const binding = await checked(device, () => {
    const visibility = GPUShaderStage.COMPUTE
    const entries: GPUBindGroupLayoutEntry[] = Array.from({ length: 7 }, (_, binding) => ({
      binding,
      visibility,
      buffer: { type: binding === 0 || binding === 2 ? 'read-only-storage' : 'storage' },
    }))
    entries.push({
      binding: 7,
      visibility,
      storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' },
    })
    if (plan.vorticityConfinement) entries.push({ binding: 8, visibility, buffer: { type: 'storage' } })
    return device.createBindGroupLayout({ label: label + 'layout', entries })
  })
  const layout = await checked(device, () => device.createPipelineLayout({ bindGroupLayouts: [binding] }))
  const sequence = plan.stages.sequence
  const compiled = await Promise.all([
    ...sequence.map(({ kernel: entryPoint }) =>
      checked(device, () =>
        device.createComputePipelineAsync({
          label: label + entryPoint,
          layout,
          compute: { module: field, entryPoint },
        }),
      ),
    ),
    checked(device, () =>
      device.createComputePipelineAsync({
        label: label + 'couple',
        layout: 'auto',
        compute: { module: particles, entryPoint: 'couple' },
      }),
    ),
  ])
  return { binding, stages: compiled.slice(0, -1), couple: compiled[compiled.length - 1] }
}

export function allocate(device: GPUDevice, plan: FluidPlan, owned: GPUBuffer[]) {
  function buffer(name: string, size: number, usage: number) {
    const b = device.createBuffer({ label: label + name, size, usage })
    owned.push(b)
    return b
  }
  const banks: Banks = Object.create(null)
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  for (const [name, resource] of Object.entries(plan.stages.resources)) {
    banks[name] = Array.from({ length: resource.banks }, (_, i) =>
      buffer(name + ' ' + i, resource.bytesPerBank, usage | GPUBufferUsage.COPY_SRC),
    )
  }
  const controls = buffer('controls', plan.controlBytes, usage)
  const drag = buffer('drag', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
  return { banks, controls, drag }
}

type Programs = Awaited<ReturnType<typeof pipelines>>
function entries(buffers: GPUBuffer[]): GPUBindGroupEntry[] {
  return buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
}

/** All stage writes cover their full grids. Bind the two physical banks
 * directly, without generic partial-write preservation copies. */
export function schedule(
  device: GPUDevice,
  plan: FluidPlan,
  programs: Programs,
  volume: GPUTexture,
  { banks, controls, drag }: ReturnType<typeof allocate>,
) {
  const view = volume.createView()
  const state = banks.state
  const groups = new Map<number, GPUBindGroup>()
  let field = 0,
    pressure = 0
  function group(bank: number) {
    const index = bank * 2 + pressure
    if (!groups.has(index)) {
      const buffers = [
        controls,
        banks.mask[0],
        state[bank],
        state[1 - bank],
        banks.divergence[0],
        banks.pressure[pressure],
        banks.pressure[1 - pressure],
      ]
      const resources: GPUBindGroupEntry[] = [...entries(buffers), { binding: 7, resource: view }]
      if (banks.curl) resources.push({ binding: 8, resource: { buffer: banks.curl[0] } })
      groups.set(
        index,
        device.createBindGroup({
          label: label + 'grid ' + index,
          layout: programs.binding,
          entries: resources,
        }),
      )
    }
    return groups.get(index)!
  }
  // Confinement adds an odd state swap. Prebind both starting banks so
  // snapshots and particle coupling always observe the last submitted bank.
  const commands: { pipeline: GPUComputePipeline; bindings: GPUBindGroup[] }[] = []
  for (const [stage, op] of plan.stages.sequence.entries()) {
    for (let n = 0; n < op.iterations; n++) {
      const bindings = plan.vorticityConfinement ? [group(field), group(1 - field)] : [group(field)]
      commands.push({ pipeline: programs.stages[stage], bindings })
      if (op.pingPong.includes('state')) field = 1 - field
      if (op.pingPong.includes('pressure')) pressure = 1 - pressure
    }
  }
  const output = (bank: number) => [state[bank], banks.divergence[0], banks.pressure[pressure]]
  const [nx, ny, nz] = plan.resolution.map(n => Math.ceil(n / 4))
  function encode(encoder: GPUCommandEncoder, substeps: number, bank: number) {
    const pass = encoder.beginComputePass({ label: label + (substeps ? 'solve' : 'clear') })
    for (let i = 0; i < Math.max(1, substeps); i++) {
      // On reset all buffers are already cleared. The final projection
      // therefore writes zero to every texel of the existing Three texture.
      for (let j = substeps ? 0 : commands.length - 1; j < commands.length; j++) {
        const cmd = commands[j]
        pass.setPipeline(cmd.pipeline)
        pass.setBindGroup(0, cmd.bindings[bank])
        pass.dispatchWorkgroups(nx, ny, nz)
      }
      bank ^= field
    }
    pass.end()
    return bank
  }

  const poolsByBank = state.map(() => new WeakMap<GpuParticlePool, GPUBindGroup>())
  const uniforms = new Uint32Array(4)
  const fraction = new Float32Array(uniforms.buffer)
  function couple(pool: GpuParticlePool, dt: number, rate: number, authored: boolean, bank: number) {
    const targets = poolsByBank[bank]
    const owner = poolStates.get(pool)
    check(
      owner && owner.device === device && !pool.disposed,
      '/fluid/pool',
      'expected a live pool on the fluid device',
    )
    const plan = owner.plan
    if (authored) {
      check(
        plan.profile?.space === 'world' && !plan.attachment && !plan.path && !plan.motionColumns,
        '/fluid/layer',
        'expected independent world-space velocity, without a path or authored velocity trajectory',
      )
    } else
      check(!plan.profile, '/fluid/pool', 'pass the live runtime, handle and layer for an authored emitter')
    check(
      typeof dt === 'number' && dt >= 0 && Number.isFinite(Math.fround(dt)),
      '/fluid/dt',
      'expected nonnegative float seconds',
    )
    check(
      typeof rate === 'number' && rate >= 0 && rate <= 1e4,
      '/fluid/drag',
      'expected drag from 0 to 10000',
    )
    if (!dt || !rate) return 0
    const count = Math.ceil(pool.capacity / 64)
    check(
      count <= device.limits.maxComputeWorkgroupsPerDimension,
      '/fluid/pool',
      'pool too large for coupling',
    )
    owner.channelOwner?.resume()
    if (!targets.has(pool))
      targets.set(
        pool,
        device.createBindGroup({
          label: label + 'pool',
          layout: programs.couple.getBindGroupLayout(0),
          entries: entries([drag, state[bank], pool.buffers.indirect, pool.buffers.particles]),
        }),
      )
    const encoder = device.createCommandEncoder({ label: label + 'couple' })
    const pass = encoder.beginComputePass()
    pass.setPipeline(programs.couple)
    pass.setBindGroup(0, targets.get(pool)!)
    pass.dispatchWorkgroups(count)
    pass.end()
    fraction[0] = -Math.expm1(-rate * dt)
    uniforms[1] = pool.layout.stride / 16
    uniforms[2] = pool.capacity
    device.queue.writeBuffer(drag, 0, uniforms)
    device.queue.submit([encoder.finish()])
    return 1
  }
  return { encode, couple, output }
}
