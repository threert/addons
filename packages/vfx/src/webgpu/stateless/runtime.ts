import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import type { PoolPlans } from '../../execution/pool.ts'
import type { QualityFrame } from '../../quality/index.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import type { EffectProgram } from '../../types.ts'
import type { StaticResources } from '../assets.ts'
import { storageBackend } from '../backend.ts'
import type { DrawFrame, RendererOptions, RenderPlay } from '../contracts.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import { createSharedDraw, type SharedDraw } from './batch-draw.ts'
import { createPlayOrder } from './play-order.ts'
import { createRuntimeSlot } from './runtime-slot.ts'

export interface StatelessEntry {
  play: string
  asset: string
  layer: string
  capacity: number
  visible: boolean
  /** Candidate slots before whole-batch rejection. Randomly expired
   * vertices inside a surviving batch collapse in the vertex stage. */
  requested: number
  grant: number
  bursts: number
  /** Per-play output contributions. Batched entries can share a draw. */
  calls: number
  batched?: true
  slot?: number
  uploadedBytes: number
  dropped: number
  culled: number
  outputs: Record<string, { visible: boolean; grant: number; calls: number }>
}
export interface StatelessFrameStats {
  /** Physical draws, including one per visible shared output. */
  readonly calls: number
  readonly batching?: {
    readonly groups: number
    readonly logicalCalls: number
    readonly savedCalls: number
    /** Visible prefix and clock uniform payload, separate from table writes. */
    readonly uniformBytes: number
  }
  readonly particles: number
  readonly bursts: number
  readonly requested: number
  readonly uploadedBytes: number
  readonly dropped: number
  readonly culled: number
  readonly dispatches: 0
  readonly ticks: 0
  readonly entries: readonly StatelessEntry[]
}

/** The lifecycle owns the relative order of mixed transparent draws.
 * Reserve the same Three object ids and the matching pooled slot. */
export interface StatelessPassControls {
  mesh(
    program: EffectProgram,
    slot: number,
    layer: StatelessLayer,
    output: string,
  ): T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial> | undefined
  slot(play: RenderPlay): number | undefined
}

type Slot = ReturnType<typeof createRuntimeSlot>
interface Bank {
  slots: Slot[]
  free: number[]
}
interface Lease {
  bank: Bank
  index: number
  owner: string
}

/** Prepared alongside the ordinary passes. The player remains the only
 * scheduler, including part clocks, drains, long frames and parameter edits. */
export function createStatelessPass(
  assets: StaticResources,
  plans: ReadonlyMap<EffectProgram, PoolPlans>,
  options: RendererOptions,
  controls?: StatelessPassControls,
) {
  const root = new T.Group()
  root.name = 'VFX | stateless emitters'
  const banks = new Map<EffectProgram, Bank>(),
    active = new Map<string, Lease>()
  const shared: SharedDraw[] = []
  const order = createPlayOrder(plans.keys())
  let disposed = false,
    generation = 0

  function release(key: string, lease: Lease) {
    active.delete(key)
    lease.bank.slots[lease.index].hide()
    lease.bank.free.push(lease.index)
  }
  function stop(id: string) {
    for (const [key, lease] of active) if (key === id || lease.owner === id) release(key, lease)
    // A caller can render again between stop() and its next update().
    for (const draw of shared) draw.present()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    const slots = [...banks.values()].flatMap(bank => bank.slots)
    for (const slot of slots) slot.hide()
    active.clear()
    banks.clear()
    order.dispose()
    releaseDrawResources([() => detachGroup(root), ...slots, ...shared])
    shared.length = 0
  }
  function acquire(play: RenderPlay, bank: Bank) {
    const { id } = play,
      previous = active.get(id),
      preferred = controls?.slot(play)
    if (previous) {
      check(
        previous.bank === bank && (preferred === undefined || preferred === previous.index),
        '/plays/id',
        'a stateless play cannot change program or pool slot',
      )
      return previous
    }
    const at = preferred === undefined ? bank.free.length - 1 : bank.free.indexOf(preferred)
    check(at >= 0, '/pool/maxActivations', 'concurrent effect parts exceed prepared stateless slots')
    const index = bank.free[at]
    bank.free[at] = bank.free[bank.free.length - 1]
    bank.free.pop()
    const lease = { bank, index, owner: play.qualityGroup ?? id }
    active.set(id, lease)
    return lease
  }
  function live() {
    check(!disposed && !assets.disposed, '/stateless', 'renderer or assets already disposed')
  }

  function prepare(plays: readonly RenderPlay[], frame: DrawFrame, quality: QualityFrame) {
    live()
    order.begin(frame.sortCamera ?? frame.views?.[0])
    const current = ++generation,
      ids = new Set(plays.map(p => p.id))
    check(ids.size === plays.length, '/plays/id', 'expected unique play ids')
    for (const [id, lease] of active) if (!ids.has(id)) release(id, lease)
    const jobs: { id: string; lease: Lease; draw: () => StatelessEntry[] }[] = []
    for (const play of plays) {
      const bank = banks.get(play.program)
      if (!bank) continue
      const lease = acquire(play, bank)
      const draw = bank.slots[lease.index].prepare(play, frame, quality)
      jobs.push({ id: play.id, lease, draw })
    }
    return (): StatelessFrameStats => {
      live()
      check(current === generation, '/stateless', 'expired stateless draw')
      generation++
      const entries: StatelessEntry[] = []
      try {
        for (const job of jobs) if (active.get(job.id) === job.lease) entries.push(...job.draw())
        // Publish selection intervals only after every table was uploaded.
        for (const group of shared) group.flush()
        for (const group of shared) group.finish(true)
        order.commit()
      } catch (error) {
        for (const group of shared) {
          group.finish(false)
          group.present()
        }
        throw error
      }
      let calls = 0,
        logicalCalls = 0,
        particles = 0,
        bursts = 0,
        requested = 0,
        uploadedBytes = 0,
        dropped = 0,
        culled = 0
      for (const e of entries) {
        logicalCalls += e.calls
        if (!e.batched) calls += e.calls
        particles += e.grant
        bursts += e.bursts
        requested += e.requested
        uploadedBytes += e.uploadedBytes
        dropped += e.dropped
        culled += e.culled
      }
      let groups = 0,
        uniformBytes = 0
      for (const draw of shared) {
        const count = draw.present()
        groups += count
        uniformBytes += count * draw.uniformBytes
      }
      calls += groups
      const batching =
        shared.length || options.pool?.batching
          ? { groups, logicalCalls, savedCalls: logicalCalls - calls, uniformBytes }
          : undefined
      return {
        calls,
        particles,
        bursts,
        requested,
        uploadedBytes,
        dropped,
        culled,
        dispatches: 0,
        ticks: 0,
        entries,
        ...(batching && { batching }),
      }
    }
  }

  try {
    live()
    for (const [program, decisions] of plans) {
      const selected = Object.values(decisions).filter(d => d.path === 'stateless')
      if (!selected.length) continue
      const renderer = options.renderer,
        backend = renderer && storageBackend(renderer)
      check(renderer && backend, '/renderer', 'expected WebGPU storage for stateless particles')
      const copies = selected[0].slots
      const layers = selected.flatMap(d => {
        check(d.slots === copies && d.stateless?.length, '/stateless', 'inconsistent stateless plan')
        return d.stateless
      })
      const fused = new Map<StatelessLayer, SharedDraw>()
      for (const decision of selected)
        if (decision.batchSlots !== undefined) {
          check(
            decision.batchSlots === copies && decision.stateless?.length,
            '/stateless',
            'invalid batch slot layout',
          )
          for (const layer of decision.stateless) {
            const group = createSharedDraw(
              root,
              program,
              layer,
              copies,
              decision.stateless.length,
              assets,
              backend,
              { ...options, renderer },
              controls,
            )
            shared.push(group)
            fused.set(layer, group)
          }
        }
      const bank: Bank = { slots: [], free: [] }
      banks.set(program, bank)
      for (let index = 0; index < copies; index++) {
        bank.slots.push(
          createRuntimeSlot(
            root,
            program,
            index,
            layers,
            assets,
            backend,
            { ...options, renderer },
            controls,
            fused,
            order,
          ),
        )
        bank.free.push(copies - index - 1)
      }
    }
    return { root, prepare, stop, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
