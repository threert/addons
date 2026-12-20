/** Admission is priority ordered, while the player runs in timestamp order.
 * Check the maximum concurrent count over the proposed half-open interval.
 * It can increase only at a start time. Compress those times and add one
 * lazily over an interval, so an overloaded cell stays O(hits log hits). */
export class Occupancy {
  readonly #starts: number[]
  readonly #values: Uint16Array
  readonly #lazy: Uint16Array
  readonly #limit: number

  constructor(capacity: number, activeEnds: Iterable<number>, starts: readonly number[]) {
    this.#limit = capacity
    this.#starts = [...new Set(starts)].sort((a, b) => a - b)
    const n = this.#starts.length
    this.#values = new Uint16Array(4 * n)
    this.#lazy = new Uint16Array(4 * n)
    for (const end of activeEnds) {
      const through = this.#index(end)
      if (through) this.#add(0, through, 1, 0, n)
    }
  }
  #index(value: number) {
    let a = 0,
      b = this.#starts.length
    while (a < b) {
      const m = (a + b) >>> 1
      if (this.#starts[m] < value) a = m + 1
      else b = m
    }
    return a
  }
  #peak(a: number, b: number, node: number, lo: number, hi: number): number {
    if (a <= lo && hi <= b) return this.#values[node]
    const m = (lo + hi) >>> 1
    const left = a < m ? this.#peak(a, b, 2 * node, lo, m) : 0
    const right = m < b ? this.#peak(a, b, 2 * node + 1, m, hi) : 0
    return this.#lazy[node] + Math.max(left, right)
  }
  #add(a: number, b: number, node: number, lo: number, hi: number) {
    if (a <= lo && hi <= b) {
      this.#values[node]++
      this.#lazy[node]++
      return
    }
    const m = (lo + hi) >>> 1
    if (a < m) this.#add(a, b, 2 * node, lo, m)
    if (m < b) this.#add(a, b, 2 * node + 1, m, hi)
    this.#values[node] = this.#lazy[node] + Math.max(this.#values[2 * node], this.#values[2 * node + 1])
  }
  reserve(start: number, end: number) {
    const a = this.#index(start),
      b = this.#index(end),
      n = this.#starts.length
    if (a >= b || this.#starts[a] !== start || this.#peak(a, b, 1, 0, n) >= this.#limit) return false
    this.#add(a, b, 1, 0, n)
    return true
  }
}
