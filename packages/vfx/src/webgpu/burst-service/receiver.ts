import { ticks } from '../../compiler.ts'
import { check } from '../../error.ts'
import { Occupancy } from '../../burst-service/occupancy.ts'
import { releaseAt, type BurstEffectPlan } from '../../burst-service/plan.ts'
import type { BurstQueue, QueuedHit } from '../../burst-service/queue.ts'
import type { BurstCell, BurstDrop, BurstReceipt } from '../../burst-service/types.ts'
import type { EffectInstance, Vec3 } from '../../types.ts'

interface Launch {
  readonly hit: QueuedHit
  readonly at: number
}

export class Receiver {
  readonly key: string
  readonly effect: string
  readonly cell: Vec3
  readonly serial: number
  readonly play: string
  readonly handle: EffectInstance
  readonly plan: BurstEffectPlan
  readonly #active = new Map<string, number>()
  #lastEnd = 0
  #fraction = 0
  issued = 0

  constructor(
    play: string,
    handle: EffectInstance,
    source: BurstReceipt,
    plan: BurstEffectPlan,
    serial: number,
  ) {
    this.play = play
    this.handle = handle
    this.plan = plan
    this.key = source.key
    this.cell = source.cell
    this.effect = source.effect
    this.serial = serial
  }
  get active() {
    return this.#active.size
  }
  get idleUs() {
    return Math.max(0, ticks(this.handle.time) - this.#lastEnd)
  }
  get empty() {
    return this.active === 0 && !this.handle.hasWork
  }
  snapshot(): BurstCell {
    const { key, effect, cell, serial, play, active } = this
    return Object.freeze({
      key,
      effect,
      cell,
      serial,
      play,
      active,
      capacity: this.plan.maxActivations,
      idle: this.idleUs / 1e6,
    })
  }

  #next(delta: number) {
    // A fresh receiver starts with zero fractional carry, even when the
    // service itself is part-way through a microsecond.
    return ticks(this.handle.time) + Math.round(delta + this.#fraction)
  }
  checkClock(delta: number) {
    const through = this.#next(delta)
    for (const layer of this.plan.layers)
      check(
        (through + 0.5) * layer.hz < 2 ** 32 * 1e6,
        '/deltaSeconds',
        'receiver exceeds the device tick range',
      )
  }

  admit(
    hits: readonly QueuedHit[],
    from: number,
    delta: number,
    queue: BurstQueue,
    accepted: BurstReceipt[],
    dropped: BurstDrop[],
  ) {
    const begin = ticks(this.handle.time),
      through = this.#next(delta)
    const starts = hits.map(hit => Math.min(through, begin + (hit.at - from)))
    const space = new Occupancy(this.plan.maxActivations, this.#active.values(), starts)
    const launches: Launch[] = []
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i],
        at = starts[i],
        end = releaseAt(this.plan, at)
      // The player receives all submissions before a single update and
      // can own at most 4096 live or future event IDs at that instant.
      if (this.active >= 4096 || !space.reserve(at, end)) {
        dropped.push(Object.freeze({ ...hit.receipt, reason: 'capacity' }))
        queue.drop(hit.token)
        continue
      }
      launches.push({ hit, at })
      this.#active.set(hit.token, end)
      this.#lastEnd = Math.max(this.#lastEnd, end)
    }

    // Priority decides eligibility only. Keep authored order for ties, and
    // submit the original signal, id and data. The existing resident queue
    // emits each equal-time group into one command table per emitter.
    launches.sort((a, b) => a.at - b.at || a.hit.ordinal - b.hit.ordinal)
    let batches = 0,
      last = -1
    for (const { hit, at } of launches) {
      const ok = this.handle.sendEvent(this.plan.signal, {
        id: hit.receipt.id,
        time: at / 1e6,
        data: hit.data,
      })
      check(ok, '/hit/id', 'unexpected duplicate receiver event')
      if (last !== at) {
        batches++
        last = at
      }
      accepted.push(hit.receipt)
    }
    this.issued += launches.length
    return batches
  }

  settle(delta: number, queue: BurstQueue) {
    const duration = delta + this.#fraction
    this.#fraction = duration - Math.round(duration)
    const now = ticks(this.handle.time)
    for (const [token, end] of this.#active)
      if (end <= now) {
        this.#active.delete(token)
        queue.complete(token)
      }
  }
}
