import { check, child } from '../error.ts'
import { fields } from './grant.ts'
import { protectionPriority } from './protected.ts'
import { byKind, qualityKinds, type QualityKind, type QualityLimits } from './kinds.ts'
import type { PerformanceLibrary } from './performance.ts'
import type { EffectProgram } from '../types.ts'

export type PlayImportance = 'critical' | 'normal' | 'background'
export interface AdaptiveTier {
  readonly world: string
  readonly effect: string
}
export interface AdaptiveEffect {
  /** Ordered from highest to lowest detail. All tiers are prepared before use. */
  readonly tiers: readonly AdaptiveTier[]
  /** Root layers kept in every tier. Their grants precede other work. */
  readonly protectedLayers?: readonly string[]
  /** Optional root layers to hide on noncritical plays under pressure. */
  readonly detailLayers?: readonly string[]
}

export interface AdaptivePlay extends AdaptiveTier {
  readonly id: string
  readonly play: string
  readonly name: string
  readonly importance: PlayImportance
  readonly priority: number
  /** The simulation tier stays fixed for the lifetime of this handle. */
  readonly tier: number
  readonly desiredTier: number
  readonly hiddenLayers: readonly string[]
  readonly reason: 'full' | 'timing' | 'capacity'
}

export function label(value: unknown, path: string): asserts value is string {
  check(typeof value === 'string' && value.trim().length > 0, path, 'expected a nonempty name')
}

export function playPriority(importance: PlayImportance, priority: number) {
  check(
    importance === 'critical' || importance === 'normal' || importance === 'background',
    '/play/importance',
    'expected critical, normal or background',
  )
  check(Number.isFinite(priority), '/play/priority', 'expected a finite priority')
  const band = importance === 'critical' ? 4 : importance === 'normal' ? 2 : 0
  return band + Math.atan(priority) / Math.PI
}

// Authored names, parameter shapes and event payloads must remain compatible
// for a caller holding a live binding or a serialized input recording.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const entries = Object.entries(a)
  return (
    entries.length === Object.keys(b).length &&
    entries.every(([k, v]) => Object.hasOwn(b, k) && same(v, (b as Record<string, unknown>)[k]))
  )
}
function compatible(full: EffectProgram, next: EffectProgram, path: string) {
  const a = full.definition,
    b = next.definition
  for (const key of ['params', 'signals', 'bindings'] as const) {
    check(
      same(a[key] ?? {}, b[key] ?? {}),
      child(path, key),
      'playback interface differs from the first tier',
    )
  }
}

function layers(input: readonly string[] | undefined, path: string) {
  const names = new Set<string>()
  if (input === undefined) return names
  check(Array.isArray(input), path, 'expected a list of layer names')
  for (const [i, name] of input.entries()) {
    label(name, child(path, i))
    check(!names.has(name), child(path, i), 'duplicate layer ' + name)
    names.add(name)
  }
  return names
}

interface Entry extends AdaptiveTier {
  readonly program: EffectProgram
}
const none: readonly string[] = Object.freeze([])

export function prepareEffect(
  name: string,
  input: AdaptiveEffect,
  program: (tier: AdaptiveTier, path: string) => EffectProgram,
) {
  const path = child('/adaptive/effects', name)
  label(name, path)
  fields(input, path, ['tiers', 'protectedLayers', 'detailLayers'])
  const protectedLayers = layers(input.protectedLayers, path + '/protectedLayers')
  const detail = layers(input.detailLayers, path + '/detailLayers')
  const tiers: Entry[] = []
  check(
    Array.isArray(input.tiers) && input.tiers.length > 0 && input.tiers.length <= 32,
    path + '/tiers',
    'expected 1 to 32 prepared tiers',
  )
  for (const [i, tier] of input.tiers.entries()) {
    const at = child(path + '/tiers', i)
    fields(tier, at, ['world', 'effect'])
    const { world, effect } = tier
    label(world, at + '/world')
    label(effect, at + '/effect')
    check(!tiers.some(t => t.world === world && t.effect === effect), at, 'duplicate world and effect')
    const p = program({ world, effect }, at)
    if (i) compatible(tiers[0].program, p, at)
    for (const key of protectedLayers) {
      check(Object.hasOwn(p.layers, key), at + '/effect', 'missing protected layer ' + key)
      if (i)
        check(
          tiers[0].program.layers[key].type === p.layers[key].type,
          at + '/effect',
          'protected layer type changed',
        )
    }
    tiers.push({ world, effect, program: p })
  }
  for (const key of detail) {
    check(!protectedLayers.has(key), path + '/detailLayers', 'protected layer ' + key + ' cannot be detail')
    check(Object.hasOwn(tiers[0].program.layers, key), path + '/detailLayers', 'unknown layer ' + key)
  }

  const last = tiers.length - 1
  function desired(level: number, importance: PlayImportance) {
    if (!level || importance === 'critical') return 0
    return Math.min(last, level + Number(importance === 'background'))
  }

  // Precompute the mask for every reachable pair. A live lower tier cannot
  // restore a layer it never owned, but an existing full play can reveal it.
  const masks = tiers.map(({ program }, tier) =>
    tiers.map((_, i) => {
      const lower = tiers[Math.max(tier, i)].program
      const hidden = Object.keys(program.layers).filter(
        key => !protectedLayers.has(key) && (detail.has(key) || !Object.hasOwn(lower.layers, key)),
      )
      return hidden.length ? Object.freeze(hidden) : none
    }),
  )
  const hidden = (tier: number, level: number, importance: PlayImportance) =>
    !level || importance === 'critical' ? none : masks[tier][desired(level, importance)]
  function select(level: number, importance: PlayImportance, free: (world: string) => boolean) {
    const target = desired(level, importance)
    let tier = target
    while (tier <= last && !free(tiers[tier].world)) tier++
    if (tier > last) {
      tier = target - 1
      while (tier >= 0 && !free(tiers[tier].world)) tier--
    }
    if (tier < 0) return
    const { world, effect } = tiers[tier]
    const reason: AdaptivePlay['reason'] = target !== tier ? 'capacity' : tier ? 'timing' : 'full'
    return { world, effect, tier, reason }
  }
  return { name, tiers, protectedLayers, desired, select, hidden }
}
export type PreparedEffect = ReturnType<typeof prepareEffect>

const kinds = {
  emitter: 'particles',
  light: 'lights',
  ribbon: 'ribbons',
  arc: 'arcs',
  mesh: 'meshes',
} as const
const counts = () => byKind(() => 0)
export const demand = () => ({ protected: counts(), demand: counts(), primary: counts() })
export type Demand = ReturnType<typeof demand>
export type Forecast = Demand & { signals: Record<QualityKind, number> }
function plus(a: number, b: number) {
  return Math.min(Number.MAX_SAFE_INTEGER, a + b)
}

function addClaim(row: Demand, kind: QualityKind, count: number, primary: boolean, protect: boolean) {
  if (protect) row.protected[kind] = plus(row.protected[kind], count)
  else {
    row.demand[kind] = plus(row.demand[kind], count)
    if (primary) row.primary[kind] = plus(row.primary[kind], count)
  }
}

/** Before the first draw or after a mask change, estimate one activation of
 * each track. Nested programs may share subgraphs, so visit each just once. */
export function estimate(effect: PreparedEffect, tier: number, hidden: readonly string[]): Forecast {
  const top = effect.tiers[tier].program
  const memo = new Map<EffectProgram, Forecast>()
  function visit(program: EffectProgram): Forecast {
    const known = memo.get(program)
    if (known) return known
    const result = { ...demand(), signals: counts() }
    memo.set(program, result)
    for (const { key, rule } of Object.values(program.tracks)) {
      if (top === program && hidden.includes(rule.layer)) continue
      const layer = program.layers[rule.layer]
      const count = program.bounds[key]?.particles ?? 1
      const protect = program === top && effect.protectedLayers.has(rule.layer)
      if (rule.on && !protect) {
        const kind = kinds[layer.type]
        result.signals[kind] = plus(result.signals[kind], count)
        continue
      }
      const primary =
        layer.type !== 'emitter' ||
        (layer.settings.importance
          ? layer.settings.importance === 'primary'
          : count === 1 || layer.settings.output.shape.kind === 'mesh')
      addClaim(result, kinds[layer.type], count, primary, protect)
    }
    for (const { program: p, rule } of Object.values(program.parts)) {
      const nested = visit(p)
      for (const kind of qualityKinds) {
        result.signals[kind] = plus(result.signals[kind], nested.signals[kind])
        if (rule.on) {
          result.signals[kind] = plus(result.signals[kind], nested.demand[kind])
          continue
        }
        result.demand[kind] = plus(result.demand[kind], nested.demand[kind])
        result.primary[kind] = plus(result.primary[kind], nested.primary[kind])
      }
    }
    return result
  }
  return visit(top)
}

/** Count visible requests, never last frame's grants. Even a zero-budget
 * play remains eligible to recover. The priority band identifies protected
 * requests without parsing renderer-specific IDs. */
export function measure(row: Demand, kind: QualityKind, count: number, primary: boolean, priority: number) {
  addClaim(row, kind, count, primary, priority > protectionPriority - 1)
}

export function performanceClaims(
  id: string,
  priority: number,
  row: Demand,
  limits: QualityLimits,
  forecast: Forecast,
  extra: Record<QualityKind, number>,
  pending: Record<QualityKind, number>,
) {
  const claims: PerformanceLibrary[] = []
  if (qualityKinds.some(k => row.protected[k] || forecast.protected[k])) {
    // A one-frame signal can come and go before the next demand sample.
    const protect = byKind(k => Math.max(row.protected[k], forecast.protected[k]))
    claims.push({ id: id + '/protected', priority: priority + protectionPriority, demand: protect, limits })
  }
  // Offer surplus to newly visible automatic tracks before reserving for
  // signals that might never fire. Count any observed excess just once.
  for (const k of qualityKinds) {
    const missing = forecast.demand[k] - row.demand[k]
    extra[k] = plus(extra[k], Math.max(0, missing))
    pending[k] = plus(pending[k], Math.max(0, forecast.signals[k] + Math.min(missing, 0)))
  }
  claims.push({ id, priority, demand: row.demand, primary: row.primary, limits })
  return claims
}
