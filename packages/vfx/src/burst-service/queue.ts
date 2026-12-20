import { ticks } from '../compiler.ts'
import { check, child } from '../error.ts'
import { MinHeap } from '../heap.ts'
import { id, record } from '../source.ts'
import type { Point, Value, Vec3 } from '../types.ts'
import { validateValue } from '../validate.ts'
import type { BurstEffectPlan, BurstServicePlan } from './plan.ts'
import type { BurstHit, BurstReceipt } from './types.ts'

function location(value: Point, path: string): Vec3 {
  const p = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && 'x' in value
      ? [value.x, value.y, value.z]
      : undefined
  check(p?.length === 3, path, 'expected a 3D point')
  const point: Vec3 = [p[0], p[1], p[2]]
  validateValue(point, 'point3', path)
  for (const v of point) check(Number.isFinite(Math.fround(v)), path, 'point exceeds device precision')
  return Object.freeze(point)
}
export function partition(effect: string, value: Point, size: number) {
  const [x, y, z] = location(value, '/point')
  const index = (n: number) => Math.floor(n / size) || 0
  const cell: Vec3 = Object.freeze([index(x), index(y), index(z)])
  check(cell.every(Number.isSafeInteger), '/point', 'cell coordinate outside safe integer range')
  return { key: effect + ':' + cell.join(','), cell }
}

interface Identity {
  readonly at: number
  readonly signature: string
}
export interface QueuedHit extends Identity {
  readonly token: string
  readonly receipt: BurstReceipt
  readonly ordinal: number
  readonly importance: number
  readonly data: Record<string, Value>
}

function capture(plan: BurstEffectPlan, source: BurstHit['data']) {
  const fields = plan.fields
  const data: Record<string, Value> = Object.create(null)
  record(source, '/hit/data', Object.keys(fields))
  for (const [key, type] of Object.entries(fields)) {
    const path = child('/hit/data', key)
    check(Object.hasOwn(source, key), path, 'missing event field')
    const raw = source[key]
    const value = typeof raw === 'number' ? raw : location(raw, path)
    validateValue(value, type, path)
    if (typeof value === 'number') {
      check(Number.isFinite(Math.fround(value)), path, 'value exceeds device precision')
      if (plan.gains.includes(key)) check(value >= 0, path, 'expected nonnegative gain')
    }
    data[key] = value
  }
  return data
}

export function order(a: QueuedHit, b: QueuedHit) {
  return b.importance - a.importance || a.at - b.at || a.ordinal - b.ordinal
}

/** Bound both pending work and completed identities. Live ids stay pinned
 * separately until every child burst of the occurrence has finished. */
export class BurstQueue {
  readonly #plan: BurstServicePlan
  readonly #waiting = new MinHeap<QueuedHit>((a, b) => order(a, b) > 0)
  readonly #live = new Map<string, Identity>()
  readonly #history = new Map<string, Identity>()
  #earliest = Infinity
  submitted = 0
  queued = 0
  rejected = 0
  cancelled = 0
  duplicates = 0
  lastQueueDrop?: BurstReceipt
  constructor(plan: BurstServicePlan) {
    this.#plan = plan
  }
  get pending() {
    return this.#waiting.size
  }
  get history() {
    return this.#history.size
  }

  emit(effect: string, hit: BurstHit, now: number) {
    this.lastQueueDrop = undefined
    const { effects, profile } = this.#plan
    const plan = effects[effect]
    check(plan, '/hit/effect', 'unregistered burst effect')
    record(hit, '/hit', ['id', 'data', 'time', 'importance'])
    const { id: key, importance = plan.priority, time } = hit
    id(key, '/hit/id')
    check(Number.isFinite(importance), '/hit/importance', 'expected finite importance')
    const data = capture(plan, hit.data)
    const token = effect + '/' + key
    const prior = this.#live.get(token) ?? this.#history.get(token)
    check(
      time === undefined || (Number.isFinite(time) && time >= 0),
      '/hit/time',
      'expected nonnegative seconds',
    )
    const at = time === undefined ? (prior?.at ?? now) : ticks(time)
    check(Number.isSafeInteger(at + plan.tailUs), '/hit/time', 'event exceeds clock range')
    const signature = JSON.stringify(data)
    if (prior) {
      check(prior.at === at && prior.signature === signature, '/hit/id', 'conflicting occurrence id')
      this.duplicates++
      return false
    }
    check(at >= now, '/hit/time', 'event is in the past')
    const cell = partition(effect, data[plan.position] as Vec3, profile.cellSize)
    const receipt = Object.freeze({ id: key, effect, time: at / 1e6, ...cell })
    const item = { receipt, data, token, importance, at, signature, ordinal: ++this.submitted }
    if (this.pending === profile.maxPending) {
      this.rejected++
      if (order(this.#waiting.first!, item) <= 0) {
        this.lastQueueDrop = receipt
        return false
      }
      const displaced = this.#waiting.pop()!
      this.lastQueueDrop = displaced.receipt
      this.#live.delete(displaced.token)
    }
    this.#waiting.push(item)
    this.#earliest = Math.min(this.#earliest, at)
    this.#live.set(token, { at, signature })
    this.queued++
    return true
  }

  take(through: number) {
    const hits: QueuedHit[] = []
    if (this.#earliest > through) return hits
    const later: QueuedHit[] = []
    this.#earliest = Infinity
    while (this.#waiting.size) {
      const hit = this.#waiting.pop()!
      if (hit.at <= through) hits.push(hit)
      else {
        later.push(hit)
        this.#earliest = Math.min(this.#earliest, hit.at)
      }
    }
    for (const item of later) this.#waiting.push(item)
    // The heap emits least important first.
    return hits.reverse()
  }

  drop(token: string) {
    this.#live.delete(token)
  }
  complete(token: string) {
    const value = this.#live.get(token)!
    this.#live.delete(token)
    if (!this.#plan.history) return
    this.#history.set(token, value)
    if (this.history > this.#plan.history) this.#history.delete(this.#history.keys().next().value!)
  }
  clear() {
    this.cancelled += this.pending
    this.lastQueueDrop = undefined
    this.#live.clear()
    this.#history.clear()
    this.#waiting.clear()
    this.#earliest = Infinity
  }
}
