import { child } from '../error.ts'
import type { CompiledTrack, EffectProgram } from '../types.ts'

export const eventSchedule = Symbol('compiled particle listener')
export const maxScheduledRows = 1 << 16
export const scheduleHeader = 16
export const routeUniformBytes = 64

export interface EventTiming {
  readonly track: string
  readonly startUs: number
  readonly periodUs: number
  readonly occurrences: number
  readonly lastUs: number
}
export function eventTiming(program: EffectProgram, track: CompiledTrack): EventTiming {
  const { key, startUs, periodUs, durationUs } = track
  const span = Math.max(0, Math.min(durationUs, program.durationUs - startUs))
  const occurrences = periodUs ? Math.ceil(span / periodUs) : 1
  const lastUs = startUs + (occurrences - 1) * periodUs
  return { track: key, startUs, periodUs, occurrences, lastUs }
}
export function timingIssue(track: CompiledTrack, timing: EventTiming) {
  const p = child('/timeline', track.key)
  if (track.rule.until)
    return { pointer: p + '/until', reason: 'a particle signal cannot be paired with a host close event' }
  // Multiplying the sub-second component by the largest ordinal is exact
  // in u32. Larger clocks are carried as a separate whole-second word.
  if (!Number.isFinite(timing.occurrences) || timing.occurrences > 4096 || timing.occurrences < 1)
    return {
      pointer: p + '/every',
      reason: 'device schedules require a finite series of at most 4096 bursts per signal',
    }
  if (!Number.isSafeInteger(timing.lastUs) || timing.lastUs > 0xfffffffe * 1e6)
    return {
      pointer: p + (timing.periodUs ? '/duration' : '/start'),
      reason: 'event time exceeds the device schedule clock',
    }
}

/** A queue holds one activation per signal. Each transfer can finish
 * previously pending activations and accept a fresh prefix of the log.
 * Only activations with due bursts are scanned, never their full fanout. */
export function eventStorage(capacity: number, events: number, depth: number) {
  const ready = capacity + Math.min(capacity, events)
  const words = 18 + depth
  const pendingBytes = 4 * (scheduleHeader + capacity * words)
  const readyBytes = 4 * ready * words
  return { capacity, ready, words, pendingBytes, readyBytes }
}

type Origins = Map<string, { first: number; last: number }>
function extend(times: Origins, key: string, first: number, last: number) {
  const span = times.get(key)
  if (!span) times.set(key, { first, last })
  else {
    span.first = Math.min(span.first, first)
    span.last = Math.max(span.last, last)
  }
}

/** On drain we can discard the part of a reservation attributable only
 * to future repeats of an already opened stream. One interval per layer,
 * independent of the number of particles, signals or timeline occurrences.
 * A contact/death after the cutoff can still start its full finite series. */
export class EventLease {
  readonly #times: Origins = new Map()
  readonly #order: readonly string[]
  #subscription = 0
  constructor(order: readonly string[]) {
    this.#order = order
  }
  observe(layer: string, at: number) {
    extend(this.#times, layer, at, at)
  }
  channel(end: number) {
    this.#subscription = Math.max(this.#subscription, end)
  }
  close(program: EffectProgram, stop: number) {
    let end = this.#subscription
    for (const key of this.#order) {
      const span = this.#times.get(key),
        layer = program.simulation?.layers[key]
      if (!span || !layer) continue
      const source = program.layers[key]
      const life = source.type === 'emitter' ? Math.round(source.maxLife * 1e6) : 0
      const lifetime = source.type === 'emitter' ? source.settings.lifetime : 0
      const minimum = Math.round((typeof lifetime === 'number' ? lifetime : Math.min(...lifetime)) * 1e6)
      for (const signal of [layer.onBirth, layer.onDeath, layer.contact?.signal]) {
        if (!signal) continue
        const death = signal === layer.onDeath,
          contact = signal === layer.contact?.signal
        const earliest =
          death && !contact && signal !== layer.onBirth && layer.contact?.response !== 'kill' ? minimum : 0
        const last = span.last + (death || contact ? life : 0)
        for (const target of program.listeners[signal] ?? []) {
          const { startUs, periodUs, lastUs, occurrences } = eventTiming(program, target)
          const first = span.first + earliest + startUs
          let through = last + lastUs
          if (last <= stop) {
            // An occurrence exactly at stop may have already been committed.
            if (first > stop) continue
            const n = periodUs ? Math.min(occurrences - 1, Math.floor((stop - first) / periodUs)) : 0
            through = Math.min(stop, last + startUs + n * periodUs)
          }
          end = Math.max(end, through + target.lifeUs)
          extend(this.#times, target.rule.layer, first, through)
        }
      }
    }
    this.#times.clear()
    return end
  }
}
