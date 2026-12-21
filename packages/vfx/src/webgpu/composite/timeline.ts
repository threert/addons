import { check, child } from '../../error.ts'
import { id, record } from '../../source.ts'

/** One window per layer. With on, start is a delay from the latest matching signal. */
export interface LayerWindow {
  readonly layer: string
  readonly start: number
  readonly duration?: number
  readonly on?: string
}

/** A named signal at an absolute time in seconds. Names may repeat. */
export interface SignalCue {
  readonly signal: string
  readonly at: number
}

export type TimelineCue = LayerWindow | SignalCue

/** Unscheduled layers play for the duration of the effect. */
export interface EffectTiming {
  readonly id: string
  readonly duration: number
  /** Pause the timeline here until the play resumes. */
  readonly holdAt?: number
  /** Repeat the timeline while preserving native objects and the elapsed clock. */
  readonly loop?: boolean
  readonly params?: Readonly<Record<string, number>>
  readonly timeline?: readonly TimelineCue[]
}

function name(value: unknown, path: string): asserts value is string {
  id(value, path)
  check(!Object.hasOwn(Object.prototype, value), path, 'expected a non-reserved identifier')
}

function positive(value: unknown, path: string): asserts value is number {
  check(
    typeof value === 'number' && Number.isFinite(value) && value > 0,
    path,
    'expected a positive duration in seconds',
  )
}

function time(value: unknown, path: string, end: number): asserts value is number {
  check(
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= end,
    path,
    'time outside the effect',
  )
}

function schedule(value: unknown, layers: Record<string, unknown>, end: number) {
  check(Array.isArray(value), '/timeline', 'expected an array of windows and signals')
  const scheduled = new Set<string>()
  for (const [i, cue] of value.entries()) {
    const path = child('/timeline', i)
    record(cue, path)
    if ('signal' in cue) {
      record(cue, path, ['signal', 'at'])
      name(cue.signal, path + '/signal')
      time(cue.at, path + '/at', end)
      continue
    }
    record(cue, path, ['layer', 'start', 'duration', 'on'])
    name(cue.layer, path + '/layer')
    check(Object.hasOwn(layers, cue.layer), path + '/layer', 'unknown layer')
    check(!scheduled.has(cue.layer), path + '/layer', 'duplicate layer window')
    scheduled.add(cue.layer)
    time(cue.start, path + '/start', end)
    if (cue.on !== undefined) name(cue.on, path + '/on')
    if (cue.duration !== undefined) {
      positive(cue.duration, path + '/duration')
      if (cue.on === undefined) {
        // A decimal endpoint such as 0.1 + 0.2 can round one unit above 0.3.
        const excess = cue.start + cue.duration - end
        check(
          cue.start < end && cue.duration <= end && excess <= Number.EPSILON * end,
          path + '/duration',
          'window exceeds the effect duration',
        )
      }
    }
  }
}

export function timing(
  data: Omit<EffectTiming, 'duration'> & { duration: number | 'manual' },
  layers: Record<string, unknown>,
  hasSimulation: boolean,
): EffectTiming {
  name(data.id, '/id')
  const manual = data.duration === 'manual'
  const duration = data.duration === 'manual' ? Infinity : data.duration
  if (!manual) positive(duration, '/duration')
  if (data.holdAt !== undefined) {
    time(data.holdAt, '/holdAt', duration)
    check(!manual && data.holdAt < duration, '/holdAt', 'hold requires time left on a finite timeline')
  }
  check(
    !data.loop || (!manual && data.holdAt === undefined),
    '/loop',
    'loop requires a finite, uninterrupted timeline',
  )
  check(data.loop === undefined || typeof data.loop === 'boolean', '/loop', 'expected a boolean')
  record(layers, '/layers')
  check(
    hasSimulation || Object.keys(layers).length > 0,
    '/layers',
    'expected at least one layer or simulation',
  )
  for (const key of Object.keys(layers)) name(key, child('/layers', key))
  for (const [key, v] of Object.entries(data.params ?? {})) {
    name(key, child('/params', key))
    check(
      typeof v === 'number' && Number.isFinite(Math.fround(v)),
      child('/params', key),
      'expected a finite float',
    )
  }
  if (data.timeline !== undefined) schedule(data.timeline, layers, duration)
  return Object.freeze({
    id: data.id,
    duration,
    holdAt: data.holdAt,
    loop: data.loop,
    params: Object.freeze({ ...data.params }),
    timeline: Object.freeze((data.timeline ?? []).map(c => Object.freeze({ ...c }))),
  })
}
