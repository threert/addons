import type * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { clearEventSchedules } from '../events/state.ts'
import { releaseDrawResources, disposeDrawGroup } from '../release.ts'
import { channelTransfer } from '../channels/transfer.ts'
import { stateOf } from '../channels/state.ts'
import { channelCursor } from '../channels/cursor.ts'
import { createSubscriber } from '../channels/spawn.ts'
import { checkLimits, headerBytes, integer, planPool, uintMax } from './plan.ts'
import { PoolCommands } from './commands.ts'
import { allocationTurn, checked, pipelines } from './device.ts'
import { backendOf, createOutput } from './output.ts'
import { snapshots } from './read.ts'
import { depthBindings } from './depth.ts'
import { checkSurfaces, surfaceEntries } from '../sampling/pool.ts'
import { poolStates, type PoolState } from './state.ts'
import { batchOf, type PoolBatch } from './submissions.ts'
import type {
  GpuParticleBuffers,
  GpuParticlePool,
  GpuParticlePoolOptions,
  ThreeParticlePool,
} from './types.ts'

export type * from './types.ts'
export { threeParticleDepth } from './depth.ts'

/** Create an independent fixed-step pool. A renderer supplies Three storage
 * attributes and the indirect mesh. A GPUDevice supplies native buffers for
 * the caller's render pass. All commands on one pool share one device queue. */
export function createParticlePool(
  renderer: T.WebGPURenderer,
  options: GpuParticlePoolOptions,
): Promise<ThreeParticlePool>
export function createParticlePool(
  device: GPUDevice,
  options: GpuParticlePoolOptions,
): Promise<GpuParticlePool>
export function createParticlePool(
  target: T.WebGPURenderer | GPUDevice,
  options: GpuParticlePoolOptions,
): Promise<GpuParticlePool>
export async function createParticlePool(
  target: T.WebGPURenderer | GPUDevice,
  options: GpuParticlePoolOptions,
): Promise<GpuParticlePool> {
  const plan = planPool(options)
  const registry = options.gpuChannels
  const cursor = options.subscribe
    ? channelCursor(registry!, options.subscribe, plan.channels!.rows)
    : undefined
  const commands = new PoolCommands(plan, cursor)
  const renderer = 'backend' in target ? target : undefined
  const factory = options.material
  if (!renderer && factory) throw TypeError('A material factory requires a Three.js WebGPURenderer')
  if (renderer && !renderer.initialized) await renderer.init()
  const device = renderer ? backendOf(renderer).device : (target as GPUDevice)
  const bus = registry ? stateOf(registry, device) : undefined
  checkLimits(plan, device.limits)
  checkSurfaces(plan, device)
  // Publisher identities seed device child launches. Reserve them in pool
  // creation order before asynchronous pipeline compilation can reorder slots.
  const publisher = plan.emitter.publish ? bus!.publisher() : undefined
  const { programs, group, depth } = await pipelines(device, plan)
  // Only immutable compilation can overlap. Build Three objects, invoke host
  // material factories and allocate per-instance resources in authored order.
  const turn = (options as { [allocationTurn]?: { predecessor?: Promise<unknown>; signal: AbortSignal } })[
    allocationTurn
  ]
  if (turn?.predecessor) await turn.predecessor
  turn?.signal.throwIfAborted()
  const attachments = new Set<() => void>()
  const owned: GPUBuffer[] = []
  let output: ReturnType<typeof createOutput> | undefined
  let reader: ReturnType<typeof snapshots> | undefined
  let camera: ReturnType<typeof depthBindings> | undefined
  let disposed = false
  let leaveChannels: (() => void) | undefined
  function live() {
    if (disposed) throw Error('Disposed GPU particle pool')
  }
  function dispose() {
    if (disposed) return
    leaveChannels?.()
    disposed = true
    const releases = [
      ...attachments,
      reader,
      output,
      camera,
      ...owned.map(b => () => b.destroy()),
      () => commands.reset(),
    ]
    attachments.clear()
    owned.length = 0
    disposeDrawGroup(releases, 'Failed to dispose GPU particle pool')
  }
  function allocate(key: keyof typeof plan.sizes) {
    const usage =
      GPUBufferUsage.STORAGE |
      GPUBufferUsage.COPY_DST |
      GPUBufferUsage.COPY_SRC |
      (key === 'indirect' ? GPUBufferUsage.INDIRECT : 0)
    const buffer = device.createBuffer({ label: 'VFX pool | ' + key, size: plan.sizes[key], usage })
    owned.push(buffer)
    return buffer
  }
  try {
    const { buffers, input, scratch, bind, resources } = await checked(device, () => {
      if (renderer) output = createOutput(renderer, plan, factory)
      if (depth) camera = depthBindings(device, depth)
      const particles = output?.particles ?? allocate('particles')
      const indirect = output?.indirect ?? allocate('indirect')
      const events = allocate('events'),
        input = allocate('input')
      const scratch = allocate('scratch')
      const resources = [input, particles, scratch, allocate('prefix'), indirect, events]
      const bind = device.createBindGroup({
        label: 'VFX pool | state',
        layout: group,
        entries: [
          ...resources.map((buffer, binding) => ({ binding, resource: { buffer } })),
          ...surfaceEntries(plan, device),
        ],
      })
      const buffers: GpuParticleBuffers = Object.freeze({ particles, indirect, events })
      return { buffers, input, scratch, bind, resources }
    })
    const channels = registry
      ? await channelTransfer(device, registry, plan, group, resources, publisher)
      : undefined
    const receive = cursor ? await createSubscriber(stateOf(registry!, device), plan, group, bind) : undefined
    bus?.live()
    checkSurfaces(plan, device)
    reader = snapshots(device, buffers, plan.eventCapacity)
    const paused = new Uint32Array((headerBytes - 16) / 4)
    let sequence: (ReturnType<PoolBatch['segments']> & { time: number }) | undefined
    const state: PoolState = {
      plan,
      device,
      commands,
      group,
      resources,
      attachments,
      graphs: new Set(),
      channels,
      publisher,
      mark(batch, multiple) {
        batch.onCancel(commands.mark(multiple))
        if (!multiple) return
        const controls = batch.segments(device, input, scratch, commands.controlBytes)
        sequence = { ...controls, time: commands.time }
        batch.onCancel(() => {
          sequence = undefined
        })
        batch.onCommit(() => {
          sequence = undefined
          if (output) output.time.value = commands.time
        })
      },
      checkpoint(from) {
        live()
        const value = commands.checkpoint(from)
        return Object.freeze({
          ...value,
          restore() {
            live()
            value.restore()
            if (output) output.time.value = commands.time
          },
        })
      },
      encode(encoder, job) {
        checkSurfaces(plan, device)
        let extra = channels?.begin(encoder, job.requested) ?? 0
        // Preserve the previous live count until the scan commits the new one.
        encoder.clearBuffer(buffers.indirect, 16)
        const depthGroup = camera?.forTexture(job.texture)
        const pass = encoder.beginComputePass({ label: 'VFX pool | integrate and compact' })
        pass.setBindGroup(0, bind)
        if (depthGroup) pass.setBindGroup(1, depthGroup)
        const count = job.requested ? programs.length : 3
        for (let i = 0; i < count; i++) {
          pass.setPipeline(programs[i])
          pass.dispatchWorkgroups(i === 1 || i === 3 ? 1 : plan.groups)
        }
        pass.end()
        extra += channels?.finish(encoder, job.requested) ?? 0
        if (job.consume) {
          channels!.beforeRoute(encoder)
          extra += receive!(encoder) + channels!.afterRoute(encoder)
        }
        return extra
      },
      upload(job, offset = 0) {
        if (job.authoredData)
          for (const { offset, data } of job.authoredData.updates)
            device.queue.writeBuffer(input, offset, data)
        if (job.fieldData?.byteLength)
          device.queue.writeBuffer(input, job.fieldData.byteOffset, job.fieldData)
        device.queue.writeBuffer(input, offset, job.data)
      },
      commit(job, extraDispatches = 0, batch) {
        const { frame, tick, steps, time } = job
        function publish() {
          job.commit()
          if (output) output.time.value = time
        }
        // The next segment needs this tick and an empty command queue.
        // The external pool clock remains pinned until the batch commits.
        if (sequence) job.commit()
        else if (batch) batch.onCommit(publish)
        else publish()
        const dispatches = job.active ? (job.requested ? programs.length : 3) + extraDispatches : 0
        return {
          frame,
          tick,
          steps,
          time,
          dispatches,
          ...(job.channelBatch !== undefined && { channelBatch: job.channelBatch }),
          ...(plan.authoredInputs && { authoredBytes: job.authoredData?.bytes ?? 0 }),
          uploadedBytes: job.active
            ? job.data.byteLength + (job.fieldData?.byteLength ?? 0) + (job.authoredData?.bytes ?? 0)
            : paused.byteLength,
        }
      },
    }

    const pool: GpuParticlePool = {
      capacity: plan.capacity,
      hz: plan.hz,
      layout: plan.layout,
      buffers,
      nodes: output?.nodes,
      mesh: output?.mesh,
      get time() {
        return sequence?.time ?? commands.time
      },
      get disposed() {
        return disposed
      },
      emit(burst) {
        live()
        state.channelOwner?.resume()
        return commands.emit(burst)
      },
      kill(batch) {
        live()
        state.channelOwner?.resume()
        commands.kill(batch)
      },
      killParticle(batch, index) {
        live()
        state.channelOwner?.resume()
        integer(index, '/pool/kill/index', 0, uintMax - 1)
        commands.kill(batch, index)
      },
      update(dt, inputs = {}) {
        live()
        checkSurfaces(plan, device)
        state.channelOwner?.resume()
        const batch = batchOf(inputs)
        check(!sequence || sequence.batch === batch, '/pool/batch', 'another submission owns this pool')
        const job = commands.prepare(dt, inputs)
        let extra = 0
        if (job.active) {
          const encoder =
            sequence?.encoder ??
            batch?.command(device, input) ??
            device.createCommandEncoder({ label: 'VFX pool | step' })
          const offset = sequence?.next(job.data.byteLength, true) ?? 0
          extra = state.encode(encoder, job)
          const encoded = batch ? undefined : encoder.finish()
          state.upload(job, offset)
          if (encoded) device.queue.submit([encoded])
        } else {
          paused[9] = job.tick
          paused[11] = job.frame
          // Order views consume only the first 16 bytes. Stage the remaining
          // counters via the idle pool's private input so a rejected submit
          // cannot change its previous clock. A fully idle batch needs no pass.
          if (sequence) {
            // The presentation may be in the same tick as the last birth.
            // Restore only its clock counters, after all previous passes.
            const offset = sequence.next(paused.byteLength, false)
            device.queue.writeBuffer(input, offset, paused)
            sequence.encoder.copyBufferToBuffer(input, offset, buffers.indirect, 16, paused.byteLength)
          } else if (batch)
            batch.onPause(device, input, encoder => {
              if (encoder) {
                device.queue.writeBuffer(input, 0, paused)
                encoder.copyBufferToBuffer(input, 0, buffers.indirect, 16, paused.byteLength)
              } else device.queue.writeBuffer(buffers.indirect, 16, paused)
            })
          else device.queue.writeBuffer(buffers.indirect, 16, paused)
        }
        return state.commit(job, extra, batch)
      },
      readStats() {
        live()
        return reader!.readStats()
      },
      readEvents() {
        live()
        return reader!.readEvents()
      },
      reset() {
        live()
        state.channelOwner?.resume()
        clearEventSchedules(pool)
        device.queue.writeBuffer(buffers.indirect, 0, new Uint32Array(headerBytes / 4))
        commands.reset()
        if (output) output.time.value = 0
      },
      dispose,
    }
    poolStates.set(pool, state)
    output?.attach(pool)
    if (bus) {
      bus.live()
      leaveChannels = bus.owners.attach(pool, !!plan.profile, cursor)
    } else leaveChannels = () => state.channelOwner?.retire()
    onDeviceLoss(device, pool)
    return pool
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

// A long-lived application may replace many pools on one device. A pending
// lost promise must not retain every retired pool and its CPU backing arrays.
function onDeviceLoss(device: GPUDevice, pool: GpuParticlePool) {
  const ref = new WeakRef(pool)
  void device.lost.then(() => ref.deref()?.dispose())
}
