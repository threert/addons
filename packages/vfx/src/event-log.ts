import { autoId } from './compiler.ts'
import { MinHeap } from './heap.ts'
import { check, child, fail } from './error.ts'
import type { Value } from './types.ts'

const activeLimit = 4096
interface Signature {
  at: number
  signature: string
}
export interface Submission extends Signature {
  /** A finite, internally generated activation admitted after a drain began. */
  tail?: boolean
  name: string
  id: string
  data: Record<string, Value>
}
export interface Occurrence extends Submission {
  ends: Map<string, number>
  refs: number
  notBefore: number
  order: number
  completedAt?: number
  onRetire?: (completedAt?: number) => void
}
export interface Closing {
  trigger: Occurrence
  count: number
}

function earlier(a: Occurrence, b: Occurrence) {
  return a.notBefore === b.notBefore ? a.order < b.order : a.notBefore < b.notBefore
}

/** An occurrence owns a reference per job and one per outstanding close.
 * History keeps only the data needed to compare a repeated submission. */
export class EventLog {
  readonly #capacity: number
  readonly #live = new Map<string, Occurrence>()
  readonly #past = new Map<string, Signature>()
  readonly #ids: string[] = []
  readonly #pending = new MinHeap<Occurrence>(earlier)
  #head = 0
  #serial = 0
  #evicted = 0
  #now = 0

  constructor(capacity = 2048) {
    check(Number.isSafeInteger(capacity) && capacity >= 0, '/eventHistory', 'expected a nonnegative integer')
    this.#capacity = capacity
  }
  get #active() {
    return this.#live.size - Number(this.#live.has(autoId))
  }
  get full() {
    return this.#active >= activeLimit
  }
  get stats() {
    return {
      active: this.#active,
      retained: this.#past.size,
      evicted: this.#evicted,
      capacity: this.#capacity,
    }
  }
  get(id: string): Signature | undefined {
    return this.#live.get(id) ?? this.#past.get(id)
  }
  trigger(id: string) {
    return this.#live.get(id)
  }

  // Admission is checked once at the host, after validating the entire
  // delivery tree. Closing a pending wait may start finite follow-up work.
  admit(event: Occurrence, waits: number, closed: number) {
    if ((event.refs || event.at > this.#now) && this.#active >= activeLimit && waits >= closed) {
      fail(
        child('/events', event.name) + '/id',
        'too many active or scheduled events (limit ' + activeLimit + ')',
      )
    }
  }

  open(event: Occurrence, closing?: Closing) {
    if (closing) {
      const { trigger, count } = closing
      trigger.ends.set(event.name, event.at)
      trigger.notBefore = Math.max(trigger.notBefore, event.at)
      this.release(trigger, count)
    }
    event.order = this.#serial++
    this.#live.set(event.id, event)
    if (!event.refs) this.release(event, 0)
  }

  release(event: Occurrence, count = 1, completedAt?: number) {
    // Draining jobs can outlive the log cleared by stop().
    if (this.#live.get(event.id) !== event) return
    if (completedAt !== undefined) event.completedAt = Math.max(event.completedAt ?? 0, completedAt)
    event.refs -= count
    if (event.refs) return
    if (event.notBefore <= this.#now) return this.#retire(event)

    // Future signals without jobs, or closed before their delayed start.
    // Keep a min-heap so ordinary frames never scan pending IDs.
    this.#pending.push(event)
  }

  advance(now: number) {
    this.#now = now
    const q = this.#pending
    while (q.first && q.first.notBefore <= now) this.#retire(q.pop()!)
  }

  #retire({ id, at, signature, onRetire, completedAt }: Occurrence) {
    this.#live.delete(id)
    onRetire?.(completedAt)
    if (id === autoId || id.startsWith('$particle/')) return
    if (this.#ids.length === this.#capacity) {
      this.#evicted++
      if (!this.#capacity) return
      this.#past.delete(this.#ids[this.#head])
      this.#ids[this.#head] = id
      this.#head = (this.#head + 1) % this.#capacity
    } else this.#ids.push(id)
    this.#past.set(id, { at, signature })
  }

  clear(keepSubEmissions = false) {
    for (const [id, event] of this.#live) {
      if (keepSubEmissions && id.startsWith('$particle/')) continue
      this.#live.delete(id)
      event.onRetire?.()
    }
    this.#past.clear()
    this.#pending.clear()
    this.#ids.length = this.#head = 0
  }
}
