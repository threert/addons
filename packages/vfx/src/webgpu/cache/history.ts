import { check, fail } from '../../error.ts'
import { integer } from '../../diagnostics/json.ts'
import type { SimulationCacheEntry } from './types.ts'

/** Ids are monotonic even across clear(). Seeking backwards does not discard
 * the future, so a re-simulated branch can be compared with its reference. */
export class History<T extends { entry: SimulationCacheEntry }> {
  readonly #capacity: number
  readonly #evict: boolean
  #serial = 0
  #rows: { slot: number; value: T }[] = []
  #cursor?: number
  #evicted = 0

  constructor(capacity: number, evict: boolean) {
    this.#capacity = capacity
    this.#evict = evict
  }
  get count() {
    return this.#rows.length
  }
  get entries() {
    return Object.freeze(this.#rows.map(row => row.value.entry))
  }
  get cursor() {
    return this.#cursor
  }
  get evicted() {
    return this.#evicted
  }
  get captures() {
    return this.#serial
  }
  reserve() {
    const full = this.count === this.#capacity
    check(!full || this.#evict, '/cache/capacity', 'simulation cache is full')
    check(this.#serial < Number.MAX_SAFE_INTEGER, '/cache/id', 'cache id space exhausted')
    return { slot: full ? this.#rows[0].slot : this.count, id: this.#serial + 1 }
  }
  commit(slot: number, value: T) {
    if (this.count === this.#capacity) {
      this.#rows.shift()
      this.#evicted++
    }
    this.#rows.push({ slot, value })
    this.#cursor = ++this.#serial
  }
  lookup(id: number) {
    integer(id, '/cache/id', 1)
    const row = this.#rows.find(item => item.value.entry.id === id)
    check(row, '/cache/id', 'snapshot ' + id + ' is unavailable or has been evicted')
    return row
  }
  seek(time: number, mode: 'exact' | 'previous' | 'nearest') {
    check(Number.isFinite(time) && time >= 0, '/cache/time', 'expected nonnegative seconds')
    check(
      ['exact', 'previous', 'nearest'].includes(mode),
      '/cache/seek',
      'expected exact, previous or nearest',
    )
    let distance = Infinity,
      selected: SimulationCacheEntry | undefined
    for (const {
      value: { entry },
    } of this.#rows) {
      // Account for representational noise such as 0.1 + 0.2, without
      // accepting distinct frame times as though they were interpolated.
      const distanceToEntry = Math.abs(time - entry.time)
      const d = distanceToEntry <= 4 * Number.EPSILON * Math.max(time, entry.time) ? 0 : distanceToEntry
      if (d && (mode === 'exact' || (mode === 'previous' && time < entry.time))) continue
      if (d > distance || (d > 0 && d === distance && selected && entry.time > selected.time)) continue
      distance = d
      selected = entry
    }
    return selected?.id ?? fail('/cache/time', 'no saved ' + mode + ' frame for ' + time + ' seconds')
  }
  rewind(count: number) {
    integer(count, '/cache/count', 1)
    const index = this.#rows.findIndex(row => row.value.entry.id === this.#cursor)
    check(index >= count, '/cache/count', 'rewind exceeds retained history')
    return this.#rows[index - count].value.entry.id
  }
  select(id: number) {
    this.#cursor = id
  }
  latest() {
    this.#cursor = this.#rows.at(-1)?.value.entry.id
  }
  clear() {
    this.#rows = []
    this.#cursor = undefined
  }
}
