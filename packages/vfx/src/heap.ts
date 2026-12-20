/** A private min-heap for pending clock boundaries. Callers choose the tie breaker. */
export class MinHeap<T> {
  readonly #values: T[] = []
  readonly #earlier: (a: T, b: T) => boolean
  constructor(earlier: (a: T, b: T) => boolean) {
    this.#earlier = earlier
  }
  get size() {
    return this.#values.length
  }
  get first(): T | undefined {
    return this.#values[0]
  }
  clear() {
    this.#values.length = 0
  }
  push(value: T) {
    const q = this.#values
    let i = q.length
    while (i) {
      const parent = (i - 1) >> 1
      if (!this.#earlier(value, q[parent])) break
      q[i] = q[parent]
      i = parent
    }
    q[i] = value
  }
  pop(): T | undefined {
    const q = this.#values,
      first = q[0],
      last = q.pop()!
    if (!q.length) return first
    let i = 0
    while (2 * i + 1 < q.length) {
      let next = 2 * i + 1
      if (next + 1 < q.length && this.#earlier(q[next + 1], q[next])) next++
      if (!this.#earlier(q[next], last)) break
      q[i] = q[next]
      i = next
    }
    q[i] = last
    return first
  }
}
