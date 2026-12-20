import type { QualityFrame } from '../quality/index.ts'
import type { LampUniforms } from './contracts.ts'
import type { LampJob } from './lights.ts'
import type { DrawStats } from './renderer.ts'

export interface RankedLamp extends LampJob {
  readonly priority: number
}
type Capture = (jobs: readonly RankedLamp[]) => void
const sinks = new WeakMap<QualityFrame, Capture>()

/** Called after per-world grants. Native point lights stay in their original
 * pools. Only the four-lamp host uniform needs one write for the whole scene. */
export function shareLamps(quality: QualityFrame, jobs: readonly RankedLamp[]) {
  const sink = sinks.get(quality)
  if (!sink) return false
  sink(jobs)
  return true
}

function clear(target: LampUniforms) {
  target.lamps.value.elements.fill(0)
  target.colors.value.elements.fill(0)
  target.charge.value = 0
}
function precedes(a: RankedLamp, b: RankedLamp) {
  return a.priority > b.priority || (a.priority === b.priority && a.rank > b.rank)
}

/** Keep at most four jobs even with many worlds. Exact ties retain the
 * original stable order within each world and declaration order across them. */
export class AdaptiveLights {
  readonly #winners: { key: string; job: RankedLamp }[] = []
  #last?: LampUniforms

  collect<T>(quality: QualityFrame, key: string, draw: () => T) {
    const previous = sinks.get(quality)
    const winners = this.#winners
    sinks.set(quality, jobs => {
      for (const job of jobs) {
        if (winners.length === 4 && !precedes(job, winners[3].job)) continue
        let i = winners.length
        while (i && precedes(job, winners[i - 1].job)) i--
        if (winners.length === 4) winners.pop()
        winners.splice(i, 0, { key, job })
      }
    })
    try {
      return draw()
    } finally {
      if (previous) sinks.set(quality, previous)
      else sinks.delete(quality)
    }
  }

  commit(target: LampUniforms | undefined, draws: Record<string, DrawStats>) {
    if (this.#last && this.#last !== target) clear(this.#last)
    this.#last = target
    if (!target) return
    clear(target)
    const p = target.lamps.value.elements,
      c = target.colors.value.elements
    for (const [i, { key, job }] of this.#winners.entries()) {
      const k = 4 * i
      for (let j = 0; j < 3; j++) {
        p[k + j] = job.center[j]
        c[k + j] = job.tint[j] * job.gain
      }
      p[k + 3] = 1 / (job.radius * job.radius)
      c[k + 3] = 1
      target.charge.value = 1
      draws[key].windows.packedLights++
    }
  }

  reset() {
    this.#winners.length = 0
  }
  dispose() {
    this.reset()
    if (this.#last) clear(this.#last)
    this.#last = undefined
  }
}
