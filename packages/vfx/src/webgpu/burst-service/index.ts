import { ticks } from '../../compiler.ts'
import { check, child } from '../../error.ts'
import { record } from '../../source.ts'
import type { Point } from '../../types.ts'
import {
  captureBurstService,
  planBurstService,
  type BurstCell,
  type BurstDrop,
  type BurstHit,
  type BurstReceipt,
  type BurstServicePlan,
  type BurstServiceProfile,
  type BurstStats,
} from '../../burst-service/index.ts'
import { BurstQueue, partition, type QueuedHit } from '../../burst-service/queue.ts'
import { captureGrant, limits } from '../../quality/grant.ts'
import type { DrawFrame } from '../contracts.ts'
import type { DrawStats } from '../renderer.ts'
import type { VfxRuntime } from '../runtime.ts'
import { releaseDrawResources } from '../release.ts'
import { Receiver } from './receiver.ts'

export type {
  BurstCell,
  BurstDrop,
  BurstHit,
  BurstReceipt,
  BurstServiceProfile,
  BurstEffectProfile,
  BurstStats,
  BurstServicePlan,
} from '../../burst-service/index.ts'

export interface BurstFrameOptions extends Partial<DrawFrame> {
  /** A host-defined cell mask. Simulation and event delivery continue. */
  readonly visibleCell?: (cell: BurstCell) => boolean
}
export interface BurstFrame {
  readonly draw: DrawStats
  readonly stats: BurstStats
  readonly cells: readonly BurstCell[]
  readonly accepted: readonly BurstReceipt[]
  readonly dropped: readonly BurstDrop[]
}

function prepared(runtime: VfxRuntime, profile: BurstServiceProfile) {
  const lifecycle = runtime?.graphics?.lifecycle
  check(
    lifecycle && !runtime.disposed && !runtime.graphics?.disposed,
    '/runtime',
    'expected a loaded runtime with resident particle pools',
  )
  const spec = captureBurstService(profile)
  const programs = new Map(Object.keys(spec.effects).map(key => [key, runtime.program(key)]))
  return planBurstService(spec, programs, { maxPlays: runtime.maxPlays, plans: lifecycle.plans })
}

function frameOptions(options: BurstFrameOptions) {
  record(options as unknown, '/frame')
  const { visibleCell, ...frame } = options
  const { quality, step, clock, budget, visible, outputVisible } = frame
  check(
    (clock === undefined || Number.isFinite(clock)) &&
      (step === undefined || (Number.isFinite(step) && step >= 0)),
    '/frame',
    'invalid clock or step',
  )
  check(
    quality === undefined || quality === 'adaptive' || quality === 'full',
    '/frame/quality',
    'invalid quality mode',
  )
  check(
    budget === undefined || (Number.isSafeInteger(budget) && budget >= 0),
    '/frame/budget',
    'invalid budget',
  )
  for (const [key, fn] of Object.entries({ visible, outputVisible, visibleCell })) {
    check(
      fn === undefined || typeof fn === 'function',
      child('/frame', key),
      'expected a visibility callback',
    )
  }
  if (frame.budgets !== undefined) frame.budgets = limits(frame.budgets, '/frame/budgets')
  if (frame.performance !== undefined) frame.performance = captureGrant(frame.performance)
  return { visibleCell, frame }
}

/** Sole frame driver for a borrowed runtime. Only the persistent receivers
 * created by this service are stopped when it retires or is disposed. */
export class BurstService {
  readonly #runtime: VfxRuntime
  readonly #generation: number
  readonly #receivers = new Map<string, Receiver>()
  readonly #queue: BurstQueue
  readonly #counts = {
    frames: 0,
    accepted: 0,
    created: 0,
    retired: 0,
    reused: 0,
    batches: 0,
    peakCells: 0,
    peakActive: 0,
  }
  readonly #rejected = { capacity: 0, cells: 0, runtime: 0 }
  readonly plan: BurstServicePlan
  #clock: number
  #now = 0
  #fraction = 0
  #disposed = false
  #busy = false

  constructor(runtime: VfxRuntime, profile: BurstServiceProfile) {
    this.plan = prepared(runtime, profile)
    this.#runtime = runtime
    this.#generation = runtime.generation
    this.#clock = runtime.time
    this.#queue = new BurstQueue(this.plan)
  }

  get disposed() {
    return this.#disposed
  }
  get time() {
    return this.#now / 1e6
  }
  /** The hit refused or displaced by the most recent emit() call. */
  get lastQueueDrop() {
    return this.#queue.lastQueueDrop
  }
  get cells(): readonly BurstCell[] {
    return Object.freeze(Array.from(this.#receivers.values(), receiver => receiver.snapshot()))
  }
  get stats(): BurstStats {
    const { submitted, queued, duplicates, pending, history, cancelled, rejected: queue } = this.#queue
    const rejected = Object.freeze({ ...this.#rejected, queue })
    const dropped = rejected.capacity + rejected.cells + rejected.runtime + queue
    let active = 0
    for (const receiver of this.#receivers.values()) active += receiver.active
    return Object.freeze({
      ...this.#counts,
      submitted,
      queued,
      dropped,
      cancelled,
      duplicates,
      rejected,
      active,
      cells: this.#receivers.size,
      pending,
      history,
    })
  }

  cellAt(effect: string, point: Point) {
    check(this.plan.effects[effect], '/effect', 'unregistered burst effect')
    return partition(effect, point, this.plan.profile.cellSize).key
  }

  /** Borrow for observation only. A released slot can immediately be reused. */
  pool(key: string, layer: string) {
    const receiver = this.#receivers.get(key)
    if (receiver && this.#runtime.generation === this.#generation)
      return this.#runtime.pool(receiver.handle, layer)
  }

  #run<T>(work: () => T) {
    const runtime = this.#runtime
    check(!this.#disposed && !this.#busy, '/service', 'burst service disposed or busy')
    check(
      !runtime.disposed && runtime.generation === this.#generation && !runtime.graphics?.disposed,
      '/runtime',
      'receiver library replaced or disposed',
    )
    check(runtime.time === this.#clock, '/runtime/time', 'runtime was advanced outside its burst service')
    this.#busy = true
    try {
      return work()
    } finally {
      this.#busy = false
    }
  }

  /** Queue a validated copy for admission on update. False means a duplicate
   * or a full queue containing equally important or higher-ranked entries. */
  emit(effect: string, hit: BurstHit) {
    return this.#run(() => this.#queue.emit(effect, hit, this.#now))
  }

  #retire(receiver: Receiver) {
    this.#receivers.delete(receiver.key)
    this.#counts.retired++
    receiver.handle.dispose()
  }
  #open(hit: BurstReceipt) {
    const plan = this.plan.effects[hit.effect],
      runtime = this.#runtime
    const handle = runtime.play(hit.effect, { seed: plan.seed, priority: plan.priority, eventHistory: 0 })
    const play = runtime.playId(handle)
    if (!play) {
      handle.dispose()
      throw new Error('Missing receiver play identity')
    }
    const receiver = new Receiver(play, handle, hit, plan, ++this.#counts.created)
    this.#receivers.set(hit.key, receiver)
    this.#counts.peakCells = Math.max(this.#counts.peakCells, this.#receivers.size)
    return receiver
  }

  #dispatch(through: number, delta: number) {
    const accepted: BurstReceipt[] = [],
      dropped: BurstDrop[] = []
    const groups = new Map<string, QueuedHit[]>()
    // take() returns most important first. Group insertion order grants
    // scarce play slots to the highest-ranked hit in each candidate cell.
    for (const hit of this.#queue.take(through)) {
      const key = hit.receipt.key
      const group = groups.get(key)
      if (group) group.push(hit)
      else groups.set(key, [hit])
    }
    const runtime = this.#runtime,
      max = this.plan.profile.maxCells
    const free = [...this.#receivers.values()]
      .filter(r => r.empty)
      .sort((a, b) => a.idleUs - b.idleUs || b.serial - a.serial)
    for (const [key, hits] of groups) {
      let receiver = this.#receivers.get(key)
      if (!receiver) {
        // Idle receivers are cache entries. Never interrupt active emitters
        // or unrelated playback to make room for a higher priority hit.
        if (this.#receivers.size >= max || runtime.activeCount >= runtime.maxPlays) {
          while (free.length && !free.at(-1)!.empty) free.pop()
          const idle = free.pop()
          if (idle) this.#retire(idle)
        }
        const reason =
          this.#receivers.size >= max
            ? 'cells'
            : runtime.activeCount >= runtime.maxPlays
              ? 'runtime'
              : undefined
        if (reason) {
          for (const hit of hits) {
            dropped.push(Object.freeze({ ...hit.receipt, reason }))
            this.#queue.drop(hit.token)
          }
          continue
        }
        receiver = this.#open(hits[0].receipt)
      }
      const previous = receiver.issued
      this.#counts.batches += receiver.admit(hits, this.#now, delta, this.#queue, accepted, dropped)
      this.#counts.reused += Math.max(0, receiver.issued - previous - Number(previous === 0))
    }
    this.#counts.accepted += accepted.length
    for (const hit of dropped) this.#rejected[hit.reason]++
    return { accepted: Object.freeze(accepted), dropped: Object.freeze(dropped) }
  }

  #settle(through: number, delta: number) {
    this.#clock = this.#runtime.time
    this.#fraction = delta + this.#fraction - (through - this.#now)
    this.#now = through
    let active = 0
    for (const receiver of this.#receivers.values()) {
      receiver.settle(delta, this.#queue)
      active += receiver.active
      if (receiver.empty && receiver.idleUs >= this.plan.idleUs) this.#retire(receiver)
    }
    this.#counts.peakActive = Math.max(this.#counts.peakActive, active)
    this.#counts.frames++
  }

  /** Deliver all due hits and submit the borrowed runtime once. */
  update(dt: number, options: BurstFrameOptions = {}): BurstFrame {
    return this.#run(() => {
      const delta = dt * 1e6
      const through = this.#now + Math.round(delta + this.#fraction)
      check(
        Number.isFinite(dt) && dt >= 0 && Number.isSafeInteger(through),
        '/deltaSeconds',
        'invalid delta time',
      )
      const { frame, visibleCell } = frameOptions(options)
      for (const plan of Object.values(this.plan.effects))
        for (const layer of plan.layers) {
          check(
            (ticks(dt) + 0.5) * layer.hz < 2 ** 32 * 1e6,
            '/deltaSeconds',
            'step exceeds the device tick range',
          )
        }
      for (const receiver of this.#receivers.values()) receiver.checkClock(delta)
      try {
        const delivered = this.#dispatch(through, delta)
        if (visibleCell) {
          const hidden = new Set<string>(),
            visible = frame.visible
          for (const receiver of this.#receivers.values()) {
            if (!visibleCell(receiver.snapshot())) hidden.add(receiver.play)
          }
          frame.visible = (id, key) => !hidden.has(id) && (visible?.(id, key) ?? true)
        }
        const draw = this.#runtime.update(dt, frame)
        this.#settle(through, delta)
        return Object.freeze({ ...delivered, draw, stats: this.stats, cells: this.cells })
      } catch (error) {
        // A caller's provider or the renderer may throw after delivery.
        // Resubmitting would duplicate events, so release only our own plays.
        releaseDrawResources([() => this.#close()], error)
      }
    })
  }

  #close() {
    this.#disposed = true
    const handles = Array.from(this.#receivers.values(), receiver => receiver.handle)
    this.#counts.retired += handles.length
    this.#receivers.clear()
    this.#queue.clear()
    releaseDrawResources(handles)
  }
  dispose() {
    if (this.#disposed) return
    check(!this.#busy, '/service', 'burst service busy')
    this.#close()
  }
}
