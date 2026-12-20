import { check, child } from '../error.ts'
import { freeze, id, record, snapshot } from '../source.ts'

export interface BurstEffectProfile {
  readonly signal: string
  /** The world-space point3 signal field. Defaults to point. */
  readonly position?: string
  readonly seed?: number
  /** Simultaneous activations, never larger than the prepared capacity. */
  readonly maxActivations?: number
  /** Stable per-receiver quality priority. */
  readonly priority?: number
}
export interface BurstServiceProfile {
  readonly cellSize: number
  readonly maxCells: number
  readonly maxPending: number
  /** Empty cell retention in seconds. Defaults to .25. */
  readonly idleSeconds?: number
  /** Retained completed IDs, in addition to pending and live IDs. */
  readonly eventHistory?: number
  readonly effects: Readonly<Record<string, BurstEffectProfile>>
}

export function name(value: unknown, path: string): asserts value is string {
  id(value, path)
  check(!Object.hasOwn(Object.prototype, value), path, 'reserved name')
}
export function count(value: unknown, path: string, max: number, min = 1): asserts value is number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    path,
    'expected an integer between ' + min + ' and ' + max,
  )
}

/** Capture a declarative profile once. No renderer references or mutable
 * host objects enter the routing policy. */
export function captureBurstService(input: unknown): BurstServiceProfile {
  const p = snapshot(input)
  record(p, '', ['cellSize', 'maxCells', 'maxPending', 'idleSeconds', 'eventHistory', 'effects'])
  check(typeof p.cellSize === 'number' && p.cellSize > 0, '/cellSize', 'expected a positive cell size')
  count(p.maxCells, '/maxCells', 4096)
  count(p.maxPending, '/maxPending', 65536)
  if (p.idleSeconds !== undefined)
    check(
      typeof p.idleSeconds === 'number' && p.idleSeconds >= 0 && p.idleSeconds <= 9007199254,
      '/idleSeconds',
      'expected nonnegative seconds in clock range',
    )
  if (p.eventHistory !== undefined) count(p.eventHistory, '/eventHistory', 65536, 0)
  record(p.effects, '/effects')
  check(Object.keys(p.effects).length, '/effects', 'expected at least one effect')
  for (const [key, value] of Object.entries(p.effects)) {
    const path = child('/effects', key)
    name(key, path)
    record(value, path, ['signal', 'position', 'seed', 'maxActivations', 'priority'])
    name(value.signal, path + '/signal')
    if (value.position !== undefined) name(value.position, path + '/position')
    if (value.seed !== undefined) count(value.seed, path + '/seed', 0xffffffff, 0)
    if (value.maxActivations !== undefined) count(value.maxActivations, path + '/maxActivations', 4096)
    if (value.priority !== undefined)
      check(typeof value.priority === 'number', path + '/priority', 'expected a finite priority')
  }
  return freeze(p) as unknown as BurstServiceProfile
}
