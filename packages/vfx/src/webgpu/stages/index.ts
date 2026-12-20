import { check, child, EffectError, fail } from '../../error.ts'
import { planSimulationStages, type SimulationStages } from '../../stages/index.ts'
import { checked } from '../pool/device.ts'
import { poolStates } from '../pool/state.ts'
import { registerStages } from '../cache/stages.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import { prepareStages } from './program.ts'
import { schedules, type StageBanks } from './schedule.ts'
import type { GpuSimulationStages, GpuStageKernels } from './types.ts'
export type * from './types.ts'

/** Borrow the pool's compacted rows on its device. No per-frame buffer allocations,
 * particle uploads or count readbacks. Call reset when the owner is reset. */
export async function createSimulationStages(
  device: GPUDevice,
  pool: GpuParticlePool,
  stages: SimulationStages,
  kernels: GpuStageKernels,
  pointer = '/stages',
): Promise<GpuSimulationStages> {
  const plan = planSimulationStages(stages, pointer)
  const owned: GPUBuffer[] = [],
    pending = new Set<GPUBuffer>()
  let frame = 0,
    disposed = false
  let unregister: (() => void) | undefined
  function live() {
    check(!disposed, pointer, 'disposed simulation stages')
    check(!pool.disposed, pointer, 'disposed particle pool')
  }
  function dispose() {
    if (disposed) return
    unregister?.()
    disposed = true
    release()
    for (const b of pending) b.destroy()
    pending.clear()
    for (const b of owned) b.destroy()
    owned.length = 0
  }
  function allocate(label: string, size: number, usage: GPUBufferUsageFlags, mappedAtCreation = false) {
    const buffer = device.createBuffer({ label: 'VFX stage | ' + label, size, usage, mappedAtCreation })
    owned.push(buffer)
    return buffer
  }
  live()
  const { programs, release, bodies } = await prepareStages(device, pool, plan, kernels, pointer)
  const iterations = Math.max(...plan.sequence.map(stage => stage.iterations))
  const stride = Math.max(16, device.limits.minUniformBufferOffsetAlignment)
  const bytes = 8 * programs.length
  try {
    live()
    const { clock, faults, banks, cycles, clear } = await checked(device, () => {
      const clock = allocate('clock', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
      const table = allocate('iterations', stride * (iterations - 1) + 16, GPUBufferUsage.UNIFORM, true)
      const words = new Uint32Array(table.getMappedRange())
      for (let i = 0; i < iterations; i++) words[(i * stride) / 4] = i
      table.unmap()
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      const faults = allocate('faults', bytes, usage)
      const clear = [faults]
      const banks: StageBanks = Object.create(null)
      for (const [key, a] of Object.entries(plan.resources)) {
        banks[key] = Array.from({ length: a.banks }, (_, i) => allocate(key + ' ' + i, a.bytesPerBank, usage))
        clear.push(...banks[key])
      }
      const cycles = schedules(device, pool, programs, banks, clock, table, stride, faults)
      return { clock, faults, banks, cycles, clear }
    })
    live()
    const values = new Float32Array(4)
    const header = new Uint32Array(values.buffer)
    const executor: GpuSimulationStages = {
      plan,
      get frame() {
        return frame
      },
      get disposed() {
        return disposed
      },
      buffer(name) {
        live()
        check(
          typeof name === 'string' && Object.hasOwn(plan.resources, name),
          child(pointer + '/resources', name),
          'unknown stage buffer',
        )
        return cycles[frame % 2].front[name]
      },
      update(dt) {
        live()
        check(
          typeof dt === 'number' && dt >= 0 && Number.isFinite(Math.fround(dt)),
          pointer + '/dt',
          'expected nonnegative float seconds',
        )
        poolStates.get(pool)?.channelOwner?.resume()
        check(frame < 0xffffffff, pointer + '/frame', 'frame counter exhausted, reset the stage sequence')
        const next = frame + 1
        const cycle = cycles[frame % 2]
        const encoder = device.createCommandEncoder({ label: 'VFX stage | update' })
        cycle.encode(encoder)
        const commands = encoder.finish()
        header[0] = next
        values[1] = dt
        values[2] = pool.time
        device.queue.writeBuffer(clock, 0, header)
        device.queue.submit([commands])
        frame = next
        return {
          frame,
          dispatches: plan.dispatches,
          uploadedBytes: values.byteLength,
          copiedBytes: cycle.copiedBytes,
          clearedBytes: cycle.clearedBytes,
        }
      },
      async readDiagnostics() {
        live()
        const result = device.createBuffer({
          label: 'VFX stage | snapshot',
          size: bytes,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        })
        pending.add(result)
        try {
          const encoder = device.createCommandEncoder({ label: 'VFX stage | diagnostics' })
          encoder.copyBufferToBuffer(faults, 0, result, 0, bytes)
          device.queue.submit([encoder.finish()])
          await result.mapAsync(GPUMapMode.READ)
          live()
          const data = new Uint32Array(result.getMappedRange())
          return plan.sequence.map(({ id }, i) => ({
            id,
            invalidValues: data[2 * i],
            outOfBoundsWrites: data[2 * i + 1],
          }))
        } finally {
          if (pending.delete(result)) result.destroy()
        }
      },
      reset() {
        live()
        poolStates.get(pool)?.channelOwner?.resume()
        const encoder = device.createCommandEncoder({ label: 'VFX stage | reset' })
        for (const buffer of clear) encoder.clearBuffer(buffer)
        device.queue.submit([encoder.finish()])
        frame = 0
      },
      dispose,
    }
    unregister = registerStages(pool, {
      executor,
      banks,
      faults,
      bodies,
      restore(value) {
        frame = value
      },
      front(value, key) {
        return cycles[value % 2].front[key]
      },
    })
    onDeviceLoss(device, executor)
    return executor
  } catch (error) {
    dispose()
    if (error instanceof EffectError) throw error
    fail(
      pointer,
      'failed to prepare simulation stages: ' + (error instanceof Error ? error.message : String(error)),
    )
  }
}

function onDeviceLoss(device: GPUDevice, executor: GpuSimulationStages) {
  const ref = new WeakRef(executor)
  void device.lost.then(() => ref.deref()?.dispose())
}
