import type { ParameterSnapshot } from '../collection.generated.ts'
import { ticks } from '../compiler.ts'
import { check, child } from '../error.ts'
import { record } from '../source.ts'
import { parameterValue, validateValue } from '../validate.ts'
import type { EffectProgram, Value, Vec3 } from '../types.ts'

/** A complete immutable play at a host time in seconds. The emitter settings
 * and material stay on the compiled program, shared by all these plays. */
export interface StatelessTrigger {
  readonly start?: number
  readonly seed?: number
  readonly origin?: Vec3
  readonly quaternion?: readonly [number, number, number, number]
  readonly scale?: number
  readonly parameters?: Readonly<Record<string, Value>>
}

export function clock(seconds: number, path = '/time') {
  check(
    Number.isFinite(seconds) && seconds >= 0 && Number.isSafeInteger(ticks(seconds)),
    path,
    'expected a non-negative time in seconds within the microsecond clock range',
  )
  return ticks(seconds)
}

export function captureTriggers(
  program: EffectProgram,
  maxPlays: number,
  triggers: readonly StatelessTrigger[],
  globals?: ParameterSnapshot,
) {
  check(
    Array.isArray(triggers) && triggers.length <= maxPlays,
    '/triggers',
    'expected at most ' + maxPlays + ' triggers',
  )
  const params = program.definition.params ?? {}
  return Array.from(triggers, (input: StatelessTrigger, i: number) => {
    const path = child('/triggers', i)
    record(input as unknown, path, ['start', 'seed', 'origin', 'quaternion', 'scale', 'parameters'])
    const { start = 0, seed = 0, origin = [0, 0, 0] as const, quaternion, scale = 1, parameters = {} } = input
    const startUs = clock(start, path + '/start')
    check(
      Number.isInteger(seed) && seed >= 0 && seed <= 0xffff_ffff,
      path + '/seed',
      'expected an unsigned 32-bit seed',
    )
    check(
      Number.isFinite(scale) && Number.isFinite(Math.fround(scale)) && Math.fround(scale) > 0,
      path + '/scale',
      'expected a positive finite float32 scale',
    )
    validateValue(origin, 'point3', path + '/origin')
    check(
      origin.every(x => Number.isFinite(Math.fround(x))),
      path + '/origin',
      'origin exceeds device precision',
    )
    if (quaternion !== undefined)
      check(
        Array.isArray(quaternion) &&
          quaternion.length === 4 &&
          quaternion.every(Number.isFinite) &&
          Math.abs(Math.hypot(...quaternion) - 1) < 1e-5,
        path + '/quaternion',
        'expected a unit quaternion',
      )
    record(parameters, path + '/parameters')
    const values: Record<string, Value> = Object.create(null)
    const follow: string[] = []
    for (const [name, spec] of Object.entries(params)) {
      if (spec.global && !Object.hasOwn(parameters, name)) {
        check(globals, child('/params', name) + '/global', 'missing parameter collection')
        values[name] = parameterValue(spec, globals.values[spec.global], child('/globals', spec.global))
        if (spec.read === 'live') follow.push(name)
      } else values[name] = spec.default
    }
    for (const [name, value] of Object.entries(parameters)) {
      const p = child(path + '/parameters', name)
      check(Object.hasOwn(params, name), p, 'undeclared parameter')
      values[name] = parameterValue(params[name], value, p)
    }
    return {
      startUs,
      seed,
      scale,
      origin: [...origin] as Vec3,
      quaternion: quaternion && ([...quaternion] as const),
      values,
      follow,
    }
  })
}
export type CapturedTrigger = ReturnType<typeof captureTriggers>[number]

/** Pin one validated collection for all plays and outputs. Once values
 * and explicit overrides never enter the live set. */
export function refreshTriggers(
  program: EffectProgram,
  triggers: readonly CapturedTrigger[],
  frame: ParameterSnapshot,
) {
  return triggers.map(trigger => {
    if (!trigger.follow.length) return trigger
    const values = { ...trigger.values }
    for (const name of trigger.follow) {
      const spec = program.definition.params![name]
      const key = spec.global!
      values[name] = parameterValue(spec, frame.values[key], child('/globals', key))
    }
    return { ...trigger, values }
  })
}

/** Visit just the live occurrences of a track. No replay of missed ticks,
 * including backwards scrubs and seeks across many repetitions. */
export function visitBursts(
  tracks: EffectProgram['start'],
  elapsedUs: number,
  durationUs: number,
  visit: (birthUs: number, index: number) => void,
) {
  if (elapsedUs < 0 || elapsedUs >= durationUs) return
  for (const { startUs, periodUs, lifeUs, durationUs: length } of tracks) {
    const age = elapsedUs - startUs
    if (age < 0) continue
    if (!periodUs) {
      if (age < lifeUs) visit(startUs, 0)
      continue
    }
    const first = Math.max(0, Math.floor((age - lifeUs) / periodUs) + 1)
    const last = Math.min(Math.floor((length - 1) / periodUs), Math.floor(age / periodUs))
    for (let i = first; i <= last; i++) visit(startUs + i * periodUs, i)
  }
}
