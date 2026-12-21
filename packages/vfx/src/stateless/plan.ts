import { check, child } from '../error.ts'
import { record, freeze } from '../source.ts'
import { outputsOf, outputPath } from '../renderers/index.ts'
import type { CompiledEmitter, CompiledTrack, EffectProgram } from '../types.ts'
import { DEFAULT_SIMULATION_HZ } from '../timing.ts'

/** Maximum simultaneous residency. Limits on draws, records and slots are independent. */
export interface StatelessLimits {
  readonly maxPlays?: number
  readonly maxParticles?: number
  readonly maxBursts?: number
  readonly maxDraws?: number
  /** Trigger table payload, excluding shared textures, static geometry and shader code. */
  readonly maxBytes?: number
}
export type StatelessReasonCode =
  | 'attachment'
  | 'signal'
  | 'part'
  | 'layer'
  | 'history'
  | 'simulation'
  | 'data'
  | 'binding'
  | 'order'
  | 'selection'
  | 'clock'
  | 'empty'
  | 'capacity'
  | 'global'
export interface StatelessReason {
  readonly code: StatelessReasonCode
  readonly pointer: string
  readonly message: string
}
export interface StatelessLayer {
  readonly key: string
  readonly emitter: CompiledEmitter
  readonly count: number
  readonly tracks: readonly CompiledTrack[]
  readonly outputs: readonly string[]
  readonly hz: number
  readonly parameters: readonly string[]
  /** One vec4 per bound parameter, after the fixed launch columns. */
  readonly stride: number
  readonly bursts: number
  readonly particles: number
}
export interface StatelessPlan {
  readonly ok: boolean
  readonly reasons: readonly StatelessReason[]
  /** Host collection keys needed by this program, even for overridden triggers. */
  readonly globals: readonly string[]
  /** Optional disjoint keepLayers lists for independent timelines.
   * Opt in at the host, recompile and budget each retained subset. */
  readonly partition?: {
    readonly stateless: readonly string[]
    readonly runtime: readonly string[]
  }
  readonly layers: readonly StatelessLayer[]
  readonly cost: {
    readonly maxPlays: number
    readonly bursts: number
    readonly particles: number
    readonly draws: number
    readonly bytes: number
    readonly bytesPerParticle: 0
    readonly dispatches: 0
    readonly ticks: 0
  }
}

const limits = {
  maxPlays: 1,
  maxBursts: 65536,
  maxParticles: 1048576,
  maxDraws: 128,
  maxBytes: 16 * 1024 * 1024,
}
export const fixedColumns = 7

function measure(layers: readonly StatelessLayer[], budget: Required<StatelessLimits>) {
  const cost = {
    maxPlays: budget.maxPlays,
    bursts: 0,
    particles: 0,
    draws: 0,
    bytes: 0,
    bytesPerParticle: 0 as const,
    dispatches: 0 as const,
    ticks: 0 as const,
  }
  for (const group of layers) {
    cost.bursts += group.bursts
    cost.particles += group.particles
    cost.bytes += group.bursts * group.stride * 16
    cost.draws += group.outputs.length
  }
  const issues: StatelessReason[] = []
  for (const [k, limit] of [
    ['bursts', 'maxBursts'],
    ['particles', 'maxParticles'],
    ['draws', 'maxDraws'],
    ['bytes', 'maxBytes'],
  ] as const) {
    if (cost[k] > budget[limit])
      issues.push({
        code: 'capacity',
        pointer: '/stateless/' + limit,
        message: 'requires ' + cost[k] + ' ' + k + ', limit ' + budget[limit],
      })
  }
  return { cost, issues }
}

interface EmitterGroup {
  readonly groups: readonly StatelessLayer[]
  readonly cost: StatelessPlan['cost']
  readonly issue?: StatelessReason
}

/** Runtime scheduling keeps the original program and owns part clocks. The
 * caller checks part placement and device limits before selecting any group. */
export function statelessEmitters(program: EffectProgram): ReadonlyMap<string, EmitterGroup> {
  const candidates = new Map<string, EmitterGroup>()
  inspect(program, {}, candidates)
  return candidates
}

/** A play and its anchors are immutable for a seek. Unsupported stateful
 * sources cause an explicit whole-program fallback, never a partial effect. */
export function planStateless(program: EffectProgram, options: StatelessLimits = {}): StatelessPlan {
  return inspect(program, options)
}

function inspect(
  program: EffectProgram,
  options: StatelessLimits,
  candidates?: Map<string, EmitterGroup>,
): StatelessPlan {
  record(options as unknown, '/stateless', Object.keys(limits))
  const budget = { ...limits }
  for (const key of Object.keys(limits) as (keyof StatelessLimits)[]) {
    const n = options[key] === undefined ? limits[key] : options[key]
    check(
      Number.isSafeInteger(n) && n > 0 && n <= (key === 'maxPlays' ? 65536 : 0xffff_ffff),
      '/stateless/' + key,
      'expected a positive integer no greater than ' + (key === 'maxPlays' ? 65536 : 0xffff_ffff),
    )
    budget[key] = n
  }
  const reasons: StatelessReason[] = [],
    layers: StatelessLayer[] = []
  const reason = (code: StatelessReasonCode, pointer: string, message: string) => {
    reasons.push({ code, pointer, message })
  }
  const { maxPlays } = budget
  const d = program.definition
  for (const key of Object.keys(program.parts))
    reason('part', child('/parts', key), 'child clocks require the effect scheduler')
  if (!candidates)
    for (const key of Object.keys(d.bindings ?? {}))
      reason('attachment', child('/bindings', key), 'playback requires a live world binding')
  const globals = [...new Set(Object.values(d.params ?? {}).flatMap(p => (p.global ? [p.global] : [])))]
  // Compiling a vec4 of plain parameters also creates an empty DataPlan.
  // The binding checks below admit those lanes without creating a data store.
  if (d.data) reason('data', '/data', 'particle data requires the data runtime')
  const groups = new Map<string, Map<number, CompiledTrack[]>>()
  for (const track of Object.values(program.tracks)) {
    const { rule, key } = track,
      at = child('/timeline', key)
    if (rule.on) reason('signal', at + '/on', 'signal-driven activation needs playback history')
    if (rule.until) reason('signal', at + '/until', 'signal-driven release needs playback history')
    if (rule.kind !== 'burst') continue
    const counts = groups.get(rule.layer) ?? new Map<number, CompiledTrack[]>()
    const rows = counts.get(rule.count) ?? []
    rows.push(track)
    counts.set(rule.count, rows)
    groups.set(rule.layer, counts)
  }
  // A manual seek cannot supply host bindings. Runtime scheduling still
  // samples them and owns each binding's freeze, drain or kill policy. Only
  // consumers of a pose or trajectory need its history. The layer checks
  // below cover direct anchors, path samples and all simulation operations.
  // Signal routing and retained data continue to require a shared owner.
  const signal = Object.keys(d.signals ?? {})[0]
  const shared =
    reasons.find(r => r.code !== 'part') ??
    (signal
      ? {
          code: 'signal' as const,
          pointer: child('/signals', signal),
          message: 'a signal graph requires one playback owner',
        }
      : undefined)
  const separable = !reasons.length && !shared
  const eligible = new Set<string>()
  for (const [key, emitter] of Object.entries(program.layers)) {
    const before = reasons.length,
      first = layers.length
    const path = child('/layers', key),
      at = path + '/settings'
    if (emitter.type !== 'emitter') {
      reason('layer', path + '/type', 'only particle emitters have a stateless draw path')
      continue
    }
    for (const [k, v] of Object.entries(emitter.inputs ?? {})) {
      if ((k === 'position' || k === 'direction') && typeof v === 'object' && 'param' in v) {
        const p = d.params?.[v.param]
        if (p?.global && p.read === 'live')
          reason('global', child(path + '/inputs', k), 'a live launch pose requires playback history')
      }
      if (typeof v === 'object' && ('binding' in v || 'path' in v || 'event' in v))
        reason('attachment', child(path + '/inputs', k), 'live pose, path or event inputs require playback')
    }
    for (const [k, v] of Object.entries(emitter.simulation ?? {}))
      if (k !== 'hz' && !(Array.isArray(v) && !v.length))
        reason(
          'simulation',
          child(path + '/simulation', k),
          'fixed-tick operations or events require simulation',
        )
    const { motion, meshSelection, lifetime } = emitter.settings
    for (const k of ['velocity', 'limit', 'noise'] as const)
      if (motion[k]) reason('simulation', at + '/motion/' + k, 'motion depends on prior integrated state')
    if (motion.sweep?.kind === 'wake')
      reason('history', at + '/motion/sweep', 'a wake requires anchor history')
    // Unsigned differences recover exact age across clock rollover. The
    // sweep kernel additionally sums age and a random phase offset in u32.
    const life = typeof lifetime === 'number' ? lifetime : lifetime[1]
    const period = motion.sweep?.cycle?.repeat ? motion.sweep.cycle.period[1] : 0
    if (Math.round(life * 1e6) + Math.round(period * 1e6) > 0xffff_ffff)
      reason('clock', at + '/lifetime', 'life plus cycle offset exceeds the microsecond clock')
    if (meshSelection)
      reason('selection', at + '/meshSelection', 'per-particle mesh selection requires an order buffer')
    const outputs: string[] = [],
      params = new Set<string>()
    for (const [name, output] of outputsOf(emitter.settings)) {
      if (output.visible === false) continue
      outputs.push(name)
      const p = outputPath(at, name)
      if (output.sort) reason('order', p + '/sort', 'per-particle ordering requires an order buffer')
      if (output.shape.kind === 'trail') reason('history', p + '/shape', 'trails require trajectory history')
      if (output.gain && typeof output.gain === 'object' && !Array.isArray(output.gain))
        reason('data', p + '/gain', 'particle attributes require stored data')
      let lanes = 0
      for (const [field, value] of Object.entries(output.bindings ?? {})) {
        const ptr = child(p + '/bindings', field)
        if (
          typeof value === 'number' ||
          Array.isArray(value) ||
          'curve' in value ||
          ('particle' in value && value.particle === 'phase')
        )
          continue
        const components = 'components' in value ? value.components : [value]
        lanes +=
          'components' in value ? 4 : 'param' in value && d.params?.[value.param]?.type !== 'float' ? 3 : 1
        for (const [i, lane] of components.entries()) {
          if (typeof lane === 'number') continue
          if ('param' in lane) params.add(lane.param)
          else
            reason(
              'binding',
              'components' in value ? ptr + '/components/' + i : ptr,
              'only constants, phase, curves and play parameters are supported',
            )
        }
      }
      if (lanes > 20) reason('capacity', p + '/bindings', 'material exceeds 20 dynamic float components')
    }
    if (outputs.length)
      for (const [count, tracks] of groups.get(key) ?? []) {
        const bursts = tracks.reduce((sum, t) => sum + program.bounds[t.key].batches, 0) * maxPlays
        if (!bursts) continue
        const particles = bursts * count,
          stride = fixedColumns + params.size
        layers.push({
          key,
          emitter,
          count,
          tracks,
          outputs,
          hz: emitter.simulation?.hz ?? DEFAULT_SIMULATION_HZ,
          parameters: [...params],
          stride,
          bursts,
          particles,
        })
      }
    if (reasons.length === before && layers.length > first) eligible.add(key)
    if (candidates) {
      const groups = layers.slice(first)
      const { cost, issues } = measure(groups, limits)
      const issue =
        shared ??
        reasons[before] ??
        issues[0] ??
        (!groups.length
          ? { code: 'empty' as const, pointer: path, message: 'no active, visible burst group' }
          : undefined)
      candidates.set(key, freeze({ groups, cost, issue }))
    }
  }
  if (!layers.length && !reasons.length) reason('empty', '/timeline', 'no visible burst tracks')
  const { cost, issues } = measure(layers, budget)
  reasons.push(...issues)
  const runtime = Object.keys(program.layers).filter(k => !eligible.has(k))
  const partition =
    separable && eligible.size && runtime.length ? { stateless: [...eligible], runtime } : undefined
  return freeze({ ok: !reasons.length, reasons, globals, ...(partition && { partition }), layers, cost })
}
