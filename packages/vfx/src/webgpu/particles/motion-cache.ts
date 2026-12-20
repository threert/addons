import type { CompiledEmitter } from '../../types.ts'
import { createMotionCursor, type MotionCursor } from '../../motion.ts'
import { initial, mix } from '../../model.ts'

interface Cached {
  layer: CompiledEmitter
  seed: number
  value: ReturnType<typeof initial>
  slot: number
  touch: number
  owner: string
  born: number
  last: number
  step: number
  ordinal: number
  cursor?: MotionCursor
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

/** A bounded per-pass cache of launch state and reusable motion checkpoints. */
export function createMotionCache(limit: number) {
  const cache: Cached[] = new Array(Math.max(1, Math.min(limit * 2, 65536)))
  const cursors: Cached[] = [],
    free: MotionCursor[] = []
  let epoch = 0,
    step = 0,
    motionReused = 0

  function begin(frameStep: number) {
    epoch++
    step = frameStep
    motionReused = 0
  }

  // Fixed-size initialization cache. A collision can restart an exact motion path,
  // but never reuses another launch's properties. Probe nearby slots before eviction.
  function start(layer: CompiledEmitter, base: number, index: number, seed = mix(base ^ layer.salt, index)) {
    let slot = seed % cache.length,
      oldest = Infinity
    for (let i = slot, n = 0; n < 4; n++, i = (i + 1) % cache.length) {
      const hit = cache[i]
      if (!hit) {
        slot = i
        break
      }
      if (hit.seed === seed && hit.layer === layer) {
        hit.touch = epoch
        return hit
      }
      if (hit.touch < oldest) {
        slot = i
        oldest = hit.touch
      }
    }
    const value = initial(layer.settings, seed)
    const srgb = layer.settings.startColorSpace === 'srgb'
    for (let k = 0; k < 3; k++) value.color[k] = Math.fround(srgb ? linear(value.color[k]) : value.color[k])
    const cell: Cached = {
      layer,
      seed,
      value,
      slot,
      touch: epoch,
      owner: '',
      born: 0,
      last: 0,
      step: 0,
      ordinal: 0,
    }
    cache[slot] = cell
    return cell
  }

  // Keep checkpoints through a temporary loss of budget. Residency is bounded
  // by cache capacity, play activity and the actual lifetime of each particle.
  function cursor(
    cell: Cached,
    owner: string,
    born: number,
    age: number,
    ordinal: number,
    historyOnly?: boolean,
  ) {
    if (cell.cursor) {
      if (
        !historyOnly &&
        cell.born === born &&
        cell.step === step &&
        cell.ordinal === ordinal &&
        cell.last <= age
      )
        motionReused++
    } else {
      if (cursors.length >= cache.length) return
      cell.cursor = free.pop() ?? createMotionCursor()
      cursors.push(cell)
    }
    cell.owner = owner
    cell.born = born
    cell.last = age
    cell.step = step
    cell.ordinal = ordinal
    return cell.cursor
  }

  function releaseCursors(times: ReadonlyMap<string, number>) {
    let keep = 0
    for (const cell of cursors) {
      const age = (times.get(cell.owner) ?? Infinity) - cell.born
      if (age >= cell.last && age < cell.value.life - 1e-10 && cache[cell.slot] === cell)
        cursors[keep++] = cell
      else {
        free.push(cell.cursor!)
        cell.owner = ''
        cell.cursor = undefined
      }
    }
    cursors.length = keep
  }

  function dispose() {
    cache.length = cursors.length = free.length = 0
  }

  return {
    begin,
    start,
    cursor,
    releaseCursors,
    dispose,
    get size() {
      return cursors.length
    },
    get reused() {
      return motionReused
    },
  }
}
