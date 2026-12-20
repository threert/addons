import { batchLimit, ticks } from '../compiler.ts'
import { check, child } from '../error.ts'
import { outputsOf } from '../renderers/index.ts'
import { freeze } from '../source.ts'
import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import type { EffectProgram, Signal } from '../types.ts'
import { captureBurstService, count, type BurstEffectProfile, type BurstServiceProfile } from './profile.ts'

interface LayerReservation {
  readonly path: 'pool' | 'standard' | 'stateless'
  readonly capacity: number
  readonly commandCapacity: number
  readonly hz: number
  readonly slots: number
}
export interface BurstPlanOptions {
  readonly maxPlays?: number
  /** Offline mirror of the renderer's pool options. */
  readonly maxActivations?: number
  readonly hz?: number
  /** Runtime planning uses the actual selected paths and reservations. */
  readonly plans?: ReadonlyMap<EffectProgram, Readonly<Record<string, LayerReservation>>>
}
export interface BurstLayerPlan {
  readonly layer: string
  readonly particles: number
  readonly commands: number
  readonly hz: number
  readonly tailUs: number
}
export interface BurstEffectPlan {
  readonly signal: string
  readonly fields: Readonly<Signal>
  readonly position: string
  readonly gains: readonly string[]
  readonly seed: number
  readonly priority: number
  readonly maxActivations: number
  readonly reservedActivations: number
  readonly particles: number
  readonly commands: number
  readonly tailUs: number
  readonly layers: readonly BurstLayerPlan[]
}
export interface BurstServicePlan {
  readonly profile: BurstServiceProfile
  readonly idleUs: number
  readonly history: number
  readonly effects: Readonly<Record<string, BurstEffectPlan>>
}

function prepare(
  key: string,
  entry: BurstEffectProfile,
  p: EffectProgram,
  options: BurstPlanOptions,
  maxCells: number,
): BurstEffectPlan {
  const path = child('/effects', key)
  const { signal, position = 'point', seed = 0, priority = 0 } = entry
  const d = p.definition,
    fields = d.signals?.[signal]
  check(d.id === key, path, 'prepared effect id does not match')
  check(fields && Object.hasOwn(d.signals!, signal), path + '/signal', 'undeclared signal')
  check(fields[position] === 'point3', path + '/position', 'expected a point3 field on ' + signal)
  check(!Number.isFinite(p.durationUs), path + '/duration', 'a receiver needs an open clock')
  check(d.finish !== 'idle', path + '/finish', 'a shared receiver must remain alive between hits')
  check(!Object.keys(p.parts).length, path + '/parts', 'a child play needs independent ownership')
  check(
    !Object.keys(d.bindings ?? {}).length,
    path + '/bindings',
    'bindings cannot vary independently per hit',
  )
  check(!d.data, path + '/data', 'per-play data and channels require a separate play')
  check(!d.paths, path + '/paths', 'paths require a separate play')
  check(!d.surfaces, path + '/surfaces', 'surfaces require a separate play')
  const reservations = options.plans?.get(p)
  if (options.plans) check(reservations, path, 'runtime did not prepare resident pools for this effect')
  const byLayer = new Map<string, { particles: number; commands: number; tailUs: number }>()
  const gains = new Set<string>()
  let commands = 0,
    particles = 0,
    tailUs = 0
  for (const track of Object.values(p.tracks)) {
    const { rule } = track,
      at = child(path + '/timeline', track.key)
    check(rule.kind === 'burst' && rule.on === signal, at, 'expected a burst triggered by ' + signal)
    check(rule.every === undefined, at + '/every', 'use a bounded burst per occurrence')
    const end = track.startUs + track.lifeUs
    check(Number.isSafeInteger(end) && end > 0, at, 'invalid activation lifetime')
    const row = byLayer.get(rule.layer) ?? { particles: 0, commands: 0, tailUs: 0 }
    row.commands++
    row.particles += rule.count
    row.tailUs = Math.max(row.tailUs, end)
    byLayer.set(rule.layer, row)
    commands++
    particles += rule.count
    tailUs = Math.max(tailUs, end)
  }
  check(commands > 0, path + '/timeline', 'expected a burst listener')
  const layers: BurstLayerPlan[] = []
  let reservedActivations = Infinity
  for (const [layer, spec] of Object.entries(p.layers)) {
    const at = child(path + '/layers', layer),
      row = byLayer.get(layer)
    check(row && spec.type === 'emitter', at, 'expected a signal-driven emitter')
    const source = spec.inputs?.position
    check(
      source && 'event' in source && source.event === position,
      at + '/inputs/position',
      'expected event field ' + position,
    )
    check(
      spec.settings.space === 'world',
      at + '/settings/space',
      'a shared emitter needs world-space positions',
    )
    const gain = spec.inputs?.gain
    if (typeof gain === 'object' && 'event' in gain) gains.add(gain.event)
    if (typeof gain === 'number') check(gain >= 0, at + '/inputs/gain', 'expected nonnegative gain')
    const sim = spec.simulation
    for (const field of ['stages', 'onBirth', 'onDeath', 'contact', 'spawn', 'path'] as const) {
      check(
        sim?.[field] === undefined,
        at + '/simulation/' + field,
        'requires independent simulation state or event routing',
      )
    }
    check(
      spec.settings.motion.sweep?.kind !== 'wake',
      at + '/settings/motion/sweep',
      'cannot share moving wake history',
    )
    for (const [name, output] of outputsOf(spec.settings)) {
      check(!output.sort, at + '/settings', 'cannot preserve independent ordering on ' + name)
      check(output.shape.kind !== 'trail', at + '/settings', 'a trail requires independent history')
    }

    const plan = reservations?.[layer]
    if (reservations) {
      check(plan?.path === 'pool', at, 'requires a prepared resident particle pool')
      check(plan.slots >= maxCells, at, 'cell count exceeds the number of prepared slots')
    }
    const hz = plan?.hz ?? sim?.hz ?? options.hz ?? DEFAULT_SIMULATION_HZ
    count(hz, at + '/simulation/hz', 4096)
    check((row.tailUs + 0.5) * hz < 2 ** 32 * 1e6, at, 'burst exceeds the device tick clock')
    const reserved = plan
      ? Math.min(Math.floor(plan.capacity / row.particles), Math.floor(plan.commandCapacity / row.commands))
      : (options.maxActivations ?? 8)
    reservedActivations = Math.min(reservedActivations, reserved)
    layers.push({ layer, hz, ...row })
  }
  // Each event occupies one live scheduler entry and emits commands for
  // every listener. The native event log and batch ceilings apply per play.
  const limit = Math.min(4096, Math.floor(batchLimit / commands), reservedActivations)
  const maxActivations = entry.maxActivations ?? limit
  check(
    maxActivations >= 1 && maxActivations <= limit,
    path + '/maxActivations',
    'requested ' + maxActivations + ' activations but prepared for ' + limit + ' per cell',
  )
  return {
    signal,
    position,
    seed,
    priority,
    maxActivations,
    reservedActivations,
    gains: [...gains],
    fields: { ...fields },
    particles,
    commands,
    tailUs,
    layers,
  }
}

export function planBurstService(
  profile: BurstServiceProfile,
  programs: ReadonlyMap<string, EffectProgram>,
  options: BurstPlanOptions = {},
): BurstServicePlan {
  const config = captureBurstService(profile)
  const { maxPlays = 64, maxActivations = 8, hz = DEFAULT_SIMULATION_HZ } = options
  count(maxPlays, '/maxPlays', Number.MAX_SAFE_INTEGER)
  count(maxActivations, '/pool/maxActivations', 10000)
  count(hz, '/pool/hz', 4096)
  check(config.maxCells <= maxPlays, '/maxCells', 'cell count exceeds runtime maxPlays')
  const effects: Record<string, BurstEffectPlan> = Object.create(null)
  for (const [key, entry] of Object.entries(config.effects)) {
    const program = programs.get(key)
    check(program, child('/effects', key), 'effect is not prepared')
    effects[key] = prepare(key, entry, program, options, config.maxCells)
  }
  return freeze({
    profile: config,
    idleUs: ticks(config.idleSeconds ?? 0.25),
    history: config.eventHistory ?? config.maxPending,
    effects,
  })
}

/** Round up to the first fixed-step boundary on which every layer has
 * finished its last delayed burst. Preserve the player's half-µs rounding,
 * reducing the clock before multiplication to avoid large tick products. */
export function releaseAt(plan: BurstEffectPlan, startUs: number) {
  let end = 0
  for (const layer of plan.layers) {
    const target = startUs + layer.tailUs
    const sec = Math.floor(target / 1e6),
      within = target - sec * 1e6
    const tick = Math.ceil(((within - 0.5) * layer.hz) / 1e6)
    const boundary = sec * 1e6 + Math.ceil((tick * 1e6) / layer.hz - 0.5)
    end = Math.max(end, target, boundary)
  }
  return end
}
