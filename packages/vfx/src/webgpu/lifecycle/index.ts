import * as T from 'three/webgpu'
import { check, child, EffectError, fail } from '../../error.ts'
import type { EffectProgram } from '../../types.ts'
import type { QualityFrame } from '../../quality/index.ts'
import { hostPlans, type HostExecution } from '../../execution/host.ts'
import { checkedCapabilities } from '../../execution/index.ts'
import { standardFallback } from '../../execution/concurrency.ts'
import { planPools, type PoolPlans } from '../../execution/pool.ts'
import { planMaterialVariants } from '../../variants.ts'
import type { StaticResources } from '../assets.ts'
import type { DrawFrame, RendererOptions, RenderPlay } from '../contracts.ts'
import { deviceCapabilities } from '../compute.ts'
import type { GpuParticleDepthFrame } from '../pool/types.ts'
import { backendOf } from '../pool/output.ts'
import { submitSlots, type PoolBatchStats, type SlotWork } from '../pool/submissions.ts'
import { writeDepth } from '../pool/depth.ts'
import { prepareSurfaceBindings, surfaceLayout } from '../sampling/index.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import { createSlot, type Slot } from './slot.ts'
import type { SimulationCacheTarget } from '../cache/types.ts'
import { channelSlot } from '../channels/state.ts'
import type { PoolEntry } from './layer.ts'
import { drawOrder } from './draw-order.ts'
import { createStatelessPass } from '../stateless/runtime.ts'

export interface PoolFrameStats {
  readonly batching: PoolBatchStats
  readonly calls: number
  readonly dispatches: number
  readonly uploadedBytes: number
  readonly entries: readonly PoolEntry[]
  readonly plans: ReadonlyMap<EffectProgram, PoolPlans>
}

export function requireStageOwner(sources: readonly EffectProgram[]) {
  for (const p of sources)
    for (const [key, layer] of Object.entries(p.layers)) {
      if (layer.type === 'emitter' && layer.settings.meshSelection)
        fail(
          child('/layers', key) + '/settings/meshSelection',
          'mesh selection requires an enabled runtime particle pool',
        )
    }
  for (const p of sources)
    for (const [key, layer] of Object.entries(p.simulation?.layers ?? {})) {
      if (layer.stages)
        fail(
          child('/layers', key) + '/simulation/stages',
          'simulation stages require an enabled runtime particle pool',
        )
    }
}

interface Bank {
  surfaces?: Awaited<ReturnType<typeof prepareSurfaceBindings>>
  readonly program: EffectProgram
  readonly slots: Slot[]
  readonly free: Slot[]
}
interface Bound {
  bank: Bank
  slot: Slot
  owner: string
  leases: Set<() => void>
}

export function planLifecycle(programs: readonly EffectProgram[], options: RendererOptions) {
  const renderer = options.renderer!,
    policy = options.pool!,
    maxPlays = options.maxPlays ?? 64
  const { device } = backendOf(renderer)
  const registry = options.gpuChannels
  if (registry)
    check(
      registry.device === device && !registry.disposed,
      '/gpuChannels',
      'expected a live GPU channel registry on this device',
    )
  const capabilities = checkedCapabilities(deviceCapabilities(renderer))
  return planPools(programs, {
    pool: policy,
    variantBudget: options.variantBudget,
    mode: options.mode,
    maxPlays,
    capabilities,
    particleMotion: options.particleMotion,
    batchSubmissions: options.batchSubmissions,
    maxParticles: options.maxParticles,
    maxTrails: options.maxTrails,
    gpuChannels: registry?.definitions,
    channelBursts: options.channelBursts,
    gpuSurfaces: surfaceLayout(options.gpuSurfaces, renderer),
    depthSurfaces: Object.keys(options.depthSurfaces ?? {}),
  })
}
export async function createLifecycle(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions,
  signal: AbortSignal,
  plans: Map<EffectProgram, PoolPlans>,
  fallback: () => void,
) {
  const renderer = options.renderer!,
    policy = options.pool!,
    registry = options.gpuChannels
  const { device } = backendOf(renderer)
  // Check all variant and storage reservations before the first allocation.
  if (!options.variantBudget) planMaterialVariants(programs, undefined, plans)
  const root = new T.Group()
  root.name = 'VFX | device emitters'
  const banks = new Map<EffectProgram, Bank>(),
    active = new Map<string, Bound>()
  const order = drawOrder()
  let stateless: ReturnType<typeof createStatelessPass> | undefined
  const hosts = hostPlans(plans)
  const execution: HostExecution = { plans: hosts, frames: new WeakMap() }
  let disposed = false
  function releaseBank(bank: Bank) {
    const errors: unknown[] = []
    for (const slot of bank.slots)
      try {
        slot.dispose()
      } catch (error) {
        errors.push(error)
      }
    try {
      bank.surfaces?.dispose()
    } catch (error) {
      errors.push(error)
    }
    bank.free.length = bank.slots.length = 0
    if (errors.length) throw new AggregateError(errors, 'Failed to retire particle slots')
  }
  function dispose() {
    if (disposed) return
    if (registry) for (const { slot } of active.values()) channelSlot(registry, slot.layers, false)
    disposed = true
    const releases = [...active.values()].flatMap(bound => [...bound.leases])
    active.clear()
    hosts.clear()
    const allocated = [...banks.values()]
    banks.clear()
    releaseDrawResources([
      ...releases,
      () => detachGroup(root),
      stateless,
      ...allocated.map(bank => () => releaseBank(bank)),
    ])
  }
  try {
    let changed = false
    for (const [program, decisions] of plans) {
      signal.throwIfAborted()
      const slots = order.reserve(program, decisions)
      const selected = Object.entries(decisions).filter(([, plan]) => plan.path === 'pool')
      if (!selected.length) continue
      const host = hosts.get(program)!
      const bank: Bank = { program, free: [], slots: [] }
      banks.set(program, bank)
      try {
        bank.surfaces = await prepareSurfaceBindings(renderer, program, decisions, options.gpuSurfaces)
        signal.throwIfAborted()
        const count = selected[0][1].slots
        for (let i = 0; i < count; i += 8) {
          const config = {
            renderer,
            assets,
            signal,
            options: { ...options, gpuSurfaces: bank.surfaces.bindings },
          }
          const jobs = await Promise.allSettled(
            Array.from({ length: Math.min(8, count - i) }, (_, j) =>
              createSlot(program, decisions, host, { ...config, index: i + j, mesh: slots?.[i + j] }),
            ),
          )
          for (const job of jobs)
            if (job.status === 'fulfilled') {
              bank.slots.push(job.value)
              for (const layer of job.value.layers.values())
                for (const view of layer.views) root.add(view.mesh)
            }
          signal.throwIfAborted()
          const failed = jobs.find(job => job.status === 'rejected')
          if (failed) throw failed.reason
        }
        bank.free.push(...bank.slots.slice().reverse())
      } catch (error) {
        signal.throwIfAborted()
        if (
          policy.mode === 'required' ||
          selected.some(
            ([key, plan]) =>
              plan.channels.length ||
              program.simulation?.layers[key]?.stages ||
              plan.skin ||
              (plan.sdf && program.surfaces?.definitions[plan.sdf]?.kind === 'host') ||
              Object.values(plan.outputs).some(out => out.selection),
          )
        )
          throw error
        releaseBank(bank)
        banks.delete(program)
        changed = true
        const reason = error instanceof Error ? error.message : String(error)
        const pointer = error instanceof EffectError ? error.pointer : '/pool/device'
        plans.set(
          program,
          Object.freeze(
            Object.fromEntries(
              Object.entries(decisions).map(([k, plan]) => [
                k,
                plan.path === 'pool' ? Object.freeze(standardFallback(plan, pointer, reason)) : plan,
              ]),
            ),
          ),
        )
      }
    }
    if ([...plans.values()].some(rows => Object.values(rows).some(plan => plan.path === 'stateless'))) {
      signal.throwIfAborted()
      stateless = createStatelessPass(assets, plans, options, {
        mesh: order.mesh,
        slot: play => active.get(play.id)?.slot.index,
      })
      root.add(stateless.root)
    }
    if (changed) {
      // Auto may have selected ordinary instance attributes after a native
      // allocation failed. Recheck those limits before any host draw exists.
      fallback()
      hosts.clear()
      for (const [p, host] of hostPlans(plans)) hosts.set(p, host)
    }
    function acquire(id: string, program: EffectProgram, owner = id) {
      const bank = banks.get(program)
      if (!bank) return
      const previous = active.get(id)
      if (previous) {
        check(previous.bank === bank, '/plays/id', 'a pooled play cannot change its program')
        return previous.slot
      }
      const slot = bank.free.at(-1)
      check(slot, '/pool/maxActivations', 'concurrent effect parts exceed prepared particle slots')
      channelSlot(registry, slot.layers, true)
      bank.free.pop()
      active.set(id, { slot, bank, owner, leases: new Set() })
      return slot
    }
    function release(id: string) {
      const bound = active.get(id)
      if (!bound) return
      channelSlot(registry, bound.slot.layers, false)
      active.delete(id)
      releaseDrawResources([
        ...bound.leases,
        () => {
          bound.slot.reset()
          bound.bank.free.push(bound.slot)
        },
      ])
    }
    function stop(id: string) {
      stateless?.stop(id)
      for (const [key, entry] of active) if (entry.owner === id) release(key)
    }
    function cacheTarget(id: string): SimulationCacheTarget | undefined {
      const bound = active.get(id)
      if (!bound) return
      const { slot, leases } = bound
      const valid = () => !disposed && active.get(id) === bound
      const seen = new Set<GPUBuffer>()
      const buffers: Record<string, GPUBuffer> = Object.create(null)
      for (const [key, layer] of slot.layers) {
        for (const { name, order } of layer.views)
          for (const [field, buffer] of Object.entries(order.buffers)) {
            if (!buffer || seen.has(buffer)) continue
            seen.add(buffer)
            buffers[key + '/' + name + '/' + field] = buffer
          }
      }
      function live() {
        check(valid(), '/cache', 'the owning playback has ended')
      }
      return {
        program: bound.bank.program,
        layers: Object.freeze(
          Object.fromEntries([...slot.layers].map(([key, { pool, stages }]) => [key, { pool, stages }])),
        ),
        buffers: Object.freeze(buffers),
        valid,
        checkpoint() {
          live()
          const checkpoint = slot.checkpoint()
          return {
            time: checkpoint.time,
            state: checkpoint.state,
            restore() {
              live()
              checkpoint.restore()
            },
          }
        },
        onRelease(release) {
          live()
          leases.add(release)
          return () => {
            leases.delete(release)
          }
        },
      }
    }
    function prepare(plays: readonly RenderPlay[], view: DrawFrame, quality: QualityFrame) {
      for (const play of plays) banks.get(play.program)?.surfaces?.validate()
      if (registry)
        check(!registry.disposed && registry.active, '/gpuChannels', 'expected an open device channel epoch')
      const ids = new Set(plays.map(play => play.id))
      for (const id of active.keys()) if (!ids.has(id)) release(id)
      const depth = new Map<string, GpuParticleDepthFrame>()
      const frames: SlotWork<PoolEntry[]>[] = []
      for (const play of plays) {
        const slot = acquire(play.id, play.program, play.qualityGroup)
        if (!slot) continue
        const frame = execution.frames.get(play.frame)
        check(frame, '/plays/frame', 'expected a runtime-owned effect frame for GPU simulation')
        for (const { plan } of slot.layers.values()) {
          const name = plan.depth
          if (!name || depth.has(name)) continue
          const input = options.depthSurfaces![name]()
          const contact = play.program.simulation!.layers
          const receiver = Object.values(contact).find(layer => layer.contact?.surface === name)!.contact!
          writeDepth(receiver, { depth: input }, 1, new Float32Array(52))
          depth.set(name, input)
        }
        frames.push(slot.prepare(play, frame, view, quality, depth))
      }
      return (): PoolFrameStats => {
        const { entries, batching } = submitSlots(device, frames, options.batchSubmissions !== false)
        let calls = 0,
          dispatches = 0,
          uploadedBytes = 0
        for (const row of entries) {
          calls += row.calls
          dispatches += row.dispatches
          uploadedBytes += row.uploadedBytes
        }
        return { plans, calls, entries, dispatches, uploadedBytes, batching }
      }
    }
    const selected = (program: EffectProgram, key: string) => {
      const path = plans.get(program)?.[key]?.path
      return path === 'pool' || path === 'stateless'
    }
    const cameraSort = [...banks.values()].some(bank =>
      [...bank.slots[0].layers.values()].some(
        layer =>
          layer.layer.settings.meshSelection?.by === 'projectedSize' ||
          layer.views.some(({ output: { sort } }) => sort && sort.by !== 'attribute'),
      ),
    )
    return {
      root,
      plans: plans as ReadonlyMap<EffectProgram, PoolPlans>,
      execution,
      selected,
      prepare,
      stateless,
      acquire,
      stop,
      dispose,
      cacheTarget,
      cameraSort,
      cacheTargets() {
        return new Map([...active.keys()].map(id => [id, cacheTarget(id)!]))
      },
      get(playId: string, layer: string) {
        return active.get(playId)?.slot.layers.get(layer)?.pool
      },
      stages(playId: string, layer: string) {
        return active.get(playId)?.slot.layers.get(layer)?.stages
      },
      get activeCount() {
        return active.size
      },
      get disposed() {
        return disposed
      },
    }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  } finally {
    order.dispose()
  }
}
export type Lifecycle = Awaited<ReturnType<typeof createLifecycle>>
