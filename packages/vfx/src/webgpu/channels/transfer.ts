import { check } from '../../error.ts'
import { checked } from '../pool/device.ts'
import type { PoolPlan } from '../pool/plan.ts'
import { stateOf } from './state.ts'
import { readShader } from './reader.ts'
import { publishShader, outbox } from './publish.ts'
import type { GpuChannels } from './types.ts'

async function compile(device: GPUDevice, code: string, entries: readonly string[]) {
  const module = await checked(device, () =>
    device.createShaderModule({ label: 'VFX channels | transfer', code }),
  )
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => 'WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  const reader = entries.length === 1
  return checked(device, async () => {
    const group = device.createBindGroupLayout({
      label: 'VFX channels | transfer',
      entries: Array.from(
        { length: reader ? 3 : 4 },
        (_, binding): GPUBindGroupLayoutEntry => ({
          binding,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: binding === 0 ? 'read-only-storage' : binding === (reader ? 2 : 3) ? 'uniform' : 'storage',
          },
        }),
      ),
    })
    const layout = device.createPipelineLayout({ bindGroupLayouts: [group] })
    const programs = await Promise.all(
      entries.map(entryPoint =>
        device.createComputePipelineAsync({
          label: 'VFX channels | ' + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    )
    return { programs, group }
  })
}

// Share repeated play slots without retaining retired effect specializations
// for the entire lifetime of a registry borrowed by a succession of worlds.
type Compiled = { code: string; pending: ReturnType<typeof compile> }
const readers = new WeakMap<GPUBindGroupLayout, Compiled>(),
  writers = new WeakMap<GPUBindGroupLayout, Compiled>()
function kernels(device: GPUDevice, pool: GPUBindGroupLayout, code: string, entries: readonly string[]) {
  const map = entries.length === 1 ? readers : writers
  const prior = map.get(pool)
  if (prior?.code === code) return prior.pending
  const pending = compile(device, code, entries)
  map.set(pool, { code, pending })
  void pending.catch(() => {
    if (map.get(pool)?.pending === pending) map.delete(pool)
  })
  return pending
}

export async function channelTransfer(
  device: GPUDevice,
  registry: GpuChannels,
  plan: PoolPlan,
  pool: GPUBindGroupLayout,
  resources: readonly GPUBuffer[],
  publisher?: number,
) {
  const state = stateOf(registry, device)
  const [input, , , prefix, , events] = resources
  const publish = plan.emitter.publish
  const reads = readShader(plan, state)
  const [read, write] = await Promise.all([
    reads ? kernels(device, pool, reads, ['resolve']) : undefined,
    publish
      ? kernels(device, pool, publishShader(plan, state.rings.get(publish.channel)!), [
          'rankRows',
          'reserve',
          'scatter',
        ])
      : undefined,
  ])
  state.live()
  const { sources, targets } = await checked(device, () => {
    const bind = (layout: GPUBindGroupLayout, buffers: GPUBuffer[]) =>
      device.createBindGroup({
        label: 'VFX channels | transfer',
        layout,
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
      })
    return {
      sources: read && state.banks.map(bank => bind(read.group, [bank, input, state.control])),
      targets: write && state.banks.map(bank => bind(write.group, [events, prefix, bank, state.control])),
    }
  })
  state.live()
  const at = outbox(plan) * 4
  if (write)
    device.queue.writeBuffer(events, at, Uint32Array.of(state.source(plan.channels!.source!), publisher!))
  const births = publish?.on === 'birth'
  function clear(encoder: GPUCommandEncoder) {
    encoder.clearBuffer(events, at + 8, (1 + plan.capacity) * 4)
  }
  function flush(encoder: GPUCommandEncoder) {
    const pass = encoder.beginComputePass({ label: 'VFX channels | publish' })
    pass.setBindGroup(0, targets![1 - state.current])
    for (const [i, program] of write!.programs.entries()) {
      pass.setPipeline(program)
      pass.dispatchWorkgroups(i === 1 ? 1 : plan.groups)
    }
    pass.end()
    return 3
  }
  return {
    begin(encoder: GPUCommandEncoder, requested: number) {
      state.live()
      check(registry.active, '/gpuChannels', 'open a channel epoch before advancing participating pools')
      if (write && (!births || requested)) clear(encoder)
      if (!read) return 0
      const pass = encoder.beginComputePass({ label: 'VFX channels | resolve' })
      pass.setBindGroup(0, sources![state.current])
      pass.setPipeline(read.programs[0])
      pass.dispatchWorkgroups(1)
      pass.end()
      return 1
    },
    finish: (encoder: GPUCommandEncoder, requested: number) =>
      write && (!births || requested) ? flush(encoder) : 0,
    // Routed births may occupy a vacated row after a checked launch fault.
    // Commit each inbound edge before its successor can reuse that slot.
    beforeRoute(encoder: GPUCommandEncoder) {
      if (births) clear(encoder)
    },
    afterRoute: (encoder: GPUCommandEncoder) => (births ? flush(encoder) : 0),
  }
}
export type ChannelTransfer = Awaited<ReturnType<typeof channelTransfer>>
