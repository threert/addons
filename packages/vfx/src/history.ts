import { check } from './error.ts'
import { vec } from './data/values.ts'
import type { AnchorHistory, Vec3 } from './types.ts'

const hz = 30,
  step = 1 / hz,
  width = 32
function mix(a: Vec3, b: Vec3, t: number): Vec3 {
  if (t <= 0 || a === b) return a
  if (t >= 1) return b
  return vec(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

export function sampleHistory(history: AnchorHistory, seconds: number): Vec3 {
  check(Number.isFinite(seconds), '/history', 'expected a finite delay')
  const pts = history.points,
    u = Math.max(0, Math.min(pts.length - 1, seconds / history.step))
  const i = Math.floor(u)
  return i === pts.length - 1 ? pts[i] : mix(pts[i], pts[i + 1], u - i)
}

/** A burst samples its anchor independently of rendering, visibility and
 * budget. Interpolation is on the effect clock. A long jump costs 32 lerps. */
export class HistoryCursor {
  readonly #grid: Vec3[] = []
  #previous?: Vec3
  #last = 0
  #slot = 0
  #segment?: number
  #snapshot?: AnchorHistory
  push(time: number, position: Vec3, segment?: number): AnchorHistory {
    const now = time * hz
    const tick = Math.floor(now)
    if (!this.#previous || this.#segment !== segment) {
      this.#grid.length = width
      this.#grid.fill(position)
    } else {
      check(now >= this.#last, '/history', 'anchor history cannot rewind')
      if (now === this.#last && position.every((v, i) => v === this.#previous![i])) return this.#snapshot!
      const n = Math.min(width, tick - this.#slot)
      for (let i = width - 1; i >= n; i--) this.#grid[i] = this.#grid[i - n]
      for (let i = 0; i < n; i++)
        this.#grid[i] = mix(this.#previous, position, (tick - i - this.#last) / (now - this.#last))
      if (now === tick) this.#grid[0] = position
    }
    this.#slot = tick
    this.#segment = segment
    this.#last = now
    this.#previous = position
    const points: Vec3[] = [position]
    let extent = 0
    for (let i = 1; i < width; i++) {
      const p = mix(this.#grid[i], this.#grid[i - 1], now - tick)
      extent = Math.max(extent, Math.hypot(position[0] - p[0], position[1] - p[1], position[2] - p[2]))
      points.push(p)
    }
    return (this.#snapshot = Object.freeze({ step, extent, points: Object.freeze(points) }))
  }
}
