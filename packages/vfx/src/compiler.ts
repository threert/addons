import { compileMaterials } from './materials.ts'
import { compileData, withDataFields } from './data/compile.ts'
import { compilePart } from './parts.ts'
import { emitterDuration } from './trail.ts'
import { compileSurfaces } from './surfaces/index.ts'
import { compileSimulation } from './simulation/compile.ts'
import { outputsOf, validateOutputBindings } from './renderers/index.ts'
import { check, child, EffectError, fail } from './error.ts'
import { large, seedOf } from './model.ts'
import { freeze, snapshot, id } from './source.ts'
import { validate } from './validate.ts'
import type {
  CompiledPart,
  CompiledLayer,
  CompiledTrack,
  EffectDefinition,
  EffectProgram,
  Resources,
  TrackBudget,
} from './types.ts'

const empty: Resources = { meshes: new Set(), materials: new Map() }
export const ticks = (seconds: number) => Math.round(seconds * 1_000_000)
export const batchLimit = 10_000
export const autoId = '$play'
const dict = <T>(): Record<string, T> => Object.create(null)

// Project closing pairs through each translation table. Keep local pairs
// separate, since they operate on different occurrences in each child.
const pairs = new WeakMap<EffectProgram, Map<string, readonly string[]>>()
export function closingSources(program: EffectProgram, name: string): readonly string[] {
  const keys = program.forwarded[name]
  if (!keys) return program.closing[name] ?? []
  let known = pairs.get(program)
  if (!known) pairs.set(program, (known = new Map()))
  const cached = known.get(name)
  if (cached) return cached
  const result = new Set(program.closing[name])
  for (const key of keys) {
    const part = program.parts[key],
      routes = part.rule.signals!
    const sources = closingSources(part.program, routes[name])
    if (sources.includes(autoId)) result.add(autoId)
    for (const [outer, inner] of Object.entries(routes)) if (sources.includes(inner)) result.add(outer)
  }
  const list = [...result]
  known.set(name, list)
  return list
}

// Internal particle IDs cannot be supplied as a host sourceEventId. Check
// both sides of a paired occurrence through every child translation table.
const paired = new WeakMap<EffectProgram, Set<string>>()
function pairedSignals(program: EffectProgram): Set<string> {
  const known = paired.get(program)
  if (known) return known
  const names = new Set<string>()
  for (const [close, open] of Object.entries(program.closing)) {
    names.add(close)
    for (const name of open) names.add(name)
  }
  for (const part of Object.values(program.parts)) {
    for (const [source, target] of Object.entries(part.rule.signals ?? {})) {
      if (pairedSignals(part.program).has(target)) names.add(source)
    }
  }
  paired.set(program, names)
  return names
}

/** Turn the one authoring format into typed layer data and integer-clock event tables.
 * Never enumerate a stream's future births, even when its entire duration is known. */
export function compileEffect<const D extends EffectDefinition>(
  source: D,
  resources?: Resources,
): EffectProgram<D>
export function compileEffect(source: unknown, resources?: Resources): EffectProgram
export function compileEffect(source: unknown, resources: Resources = empty): EffectProgram {
  return createCompiler(resources)(source)
}

/** Compile a set of named definitions as one graph, sharing child plans and
 * checking all entries before exposing any program to a caller. */
export function compileLibrary(
  sources: readonly unknown[],
  resources: Resources = empty,
): ReadonlyMap<string, EffectProgram> {
  check(Array.isArray(sources) && sources.length, '/effects', 'expected a nonempty effect list')
  const effects = new Map(resources.effects)
  const entries = new Map<string, unknown>()
  for (let i = 0; i < sources.length; i++) {
    const path = child('/effects', i)
    let source: ReturnType<typeof snapshot>
    try {
      source = snapshot(sources[i])
    } catch (error) {
      if (error instanceof EffectError) fail(path + error.pointer, error.expected)
      throw error
    }
    id(source.id, path + '/id')
    check(!entries.has(source.id), path + '/id', 'duplicate effect ' + source.id)
    entries.set(source.id, source)
    effects.set(source.id, source)
  }
  const compile = createCompiler({ ...resources, effects })
  const result = new Map<string, EffectProgram>()
  for (const [name, source] of entries) {
    try {
      result.set(name, compile(source, name))
    } catch (error) {
      if (error instanceof EffectError) fail(child('/effects', name) + error.pointer, error.expected)
      throw error
    }
  }
  return result
}

function createCompiler(resources: Resources) {
  const compiled = new Map<string, EffectProgram>()
  const active = new Set<string>()
  function visit(value: unknown, expected?: string): EffectProgram {
    const prepared = expected === undefined ? undefined : compiled.get(expected)
    if (prepared) return prepared
    const d = snapshot(value)
    validate(d, withDataFields(d, resources))
    if (expected !== undefined)
      check(d.id === expected, '/id', 'effect registry key does not match its definition')
    active.add(d.id)
    const plan = build(d, resources, (name, path) => {
      check(!active.has(name), path, 'cyclic effect reference ' + [...active, name].join(' → '))
      const cached = compiled.get(name)
      if (cached) return cached
      const registry = resources.effects
      check(
        typeof registry?.get === 'function' && typeof registry.has === 'function' && registry.has(name),
        path,
        'unresolved effect ' + name,
      )
      try {
        return visit(registry!.get(name), name)
      } catch (e) {
        if (e instanceof EffectError) fail(path + e.pointer, e.expected)
        throw e
      }
    })
    active.delete(d.id)
    compiled.set(d.id, plan)
    return plan
  }
  return visit
}

function build(
  d: EffectDefinition,
  resources: Resources,
  resolve: (name: string, path: string) => EffectProgram,
): EffectProgram {
  const materials = new Set<string>(),
    meshes = new Set<string>(),
    fields = new Set<string>()
  const { plan: materialPlan, data: reads } = compileMaterials(d, resources)
  const data = compileData({ ...d, layers: d.layers ?? {} }, resources, reads)
  validateOutputBindings(d, data)
  const surfaces = compileSurfaces(d.surfaces)
  const sources = { ...d.layers }
  for (const [key, emitter] of Object.entries(data?.emitters ?? {})) {
    const layer = sources[key]
    if (layer.type === 'emitter' && emitter.needsPose && !layer.simulation)
      sources[key] = { ...layer, simulation: {} }
  }
  const simulation = compileSimulation({ ...d, layers: sources })
  for (const field of simulation?.fields ?? []) fields.add(field)
  for (const access of data?.accesses ?? []) if (access.kind === 'field') fields.add(access.name)
  const layers = dict<CompiledLayer>(),
    tracks = dict<CompiledTrack>(),
    bounds = dict<TrackBudget>()
  const start: CompiledTrack[] = [],
    listeners = dict<CompiledTrack[]>(),
    closing = dict<string[]>()
  const durationUs = d.duration === undefined ? Infinity : ticks(d.duration)

  for (const [key, layer] of Object.entries(sources)) {
    if (layer.type === 'ribbon' && layer.settings) materials.add(layer.settings.material)
    if (layer.type !== 'emitter') {
      layers[key] = layer
      continue
    }
    if (layer.settings.motion.sweep?.kind === 'wake') {
      const p = child('/layers', key)
      check(layer.settings.space === 'local', p + '/settings/space', 'a wake follows a live local anchor')
      check(
        !layer.simulation?.path && !layer.simulation?.spawn,
        p + '/simulation',
        'a wake already has a world anchor',
      )
    }
    layers[key] = { ...layer, maxLife: large(layer.settings.lifetime), salt: seedOf(key) }
    for (const [, output] of outputsOf(layer.settings)) {
      materials.add(output.material)
      if (output.shape.kind === 'mesh') meshes.add(output.shape.mesh)
    }
  }
  for (const [key, rule] of Object.entries(d.timeline ?? {})) {
    const layer = layers[rule.layer]
    const track: CompiledTrack = {
      key,
      rule,
      startUs: ticks(rule.start ?? 0),
      lifeUs: layer.type === 'emitter' ? ticks(emitterDuration(layer.settings)) : 0,
      periodUs: rule.kind === 'burst' ? ticks(rule.every ?? 0) : 0,
      durationUs: rule.duration === undefined ? Infinity : ticks(rule.duration),
      tailUs: rule.kind === 'window' ? ticks(rule.tail ?? 0) : 0,
    }
    if (rule.kind === 'burst') {
      const length = Math.max(0, Math.min(track.lifeUs, track.durationUs, durationUs - track.startUs))
      const batches = track.periodUs ? Math.ceil(length / track.periodUs) : Number(length > 0)
      const path = child('/timeline', key)
      check(
        batches <= batchLimit,
        path + '/every',
        'more than ' + batchLimit + ' simultaneous batches per activation',
      )
      check(
        Number.isSafeInteger(batches * rule.count),
        path + '/count',
        'active particle count exceeds safe integer precision',
      )
      bounds[key] = { batches, particles: batches * rule.count }
    }
    tracks[key] = track
    if (rule.on === undefined) start.push(track)
    else (listeners[rule.on] ??= []).push(track)
    if (rule.until) {
      const sources = (closing[rule.until] ??= [])
      const source = rule.on ?? autoId
      if (!sources.includes(source)) sources.push(source)
    }
  }
  const forwarded = dict<string[]>()
  const parts = dict<CompiledPart>(),
    partStarts: CompiledPart[] = [],
    partListeners = dict<CompiledPart[]>()
  for (const [key, rule] of Object.entries(d.parts ?? {})) {
    const part = (parts[key] = compilePart(key, rule, d, resolve))
    if (rule.on === undefined) partStarts.push(part)
    else (partListeners[rule.on] ??= []).push(part)
    for (const name of part.until) {
      const sources = (closing[name] ??= [])
      if (!sources.includes(rule.on ?? autoId)) sources.push(rule.on ?? autoId)
    }
    for (const [name, target] of Object.entries(rule.signals ?? {})) {
      if (simulation?.signals.includes(name))
        check(
          !pairedSignals(part.program).has(target),
          child(child('/parts', key) + '/signals', name),
          'particle signals cannot enter a paired child route',
        )
      const sources = closingSources(part.program, target)
      if (sources.length && !sources.includes(autoId)) {
        check(
          Object.values(rule.signals!).some(value => sources.includes(value)),
          child(child('/parts', key) + '/signals', name),
          'forward a matching opening signal to this part',
        )
      }
      ;(forwarded[name] ??= []).push(key)
    }
    const deps = part.program.resources
    for (const mat of deps.materials) materials.add(mat)
    for (const mesh of deps.meshes) meshes.add(mesh)
    for (const field of deps.fields) fields.add(field)
  }
  return freeze({
    definition: d,
    ...(materialPlan && { materialPlan }),
    ...(data && { data }),
    ...(surfaces && { surfaces }),
    ...(simulation && { simulation }),
    layers,
    tracks,
    start,
    listeners,
    closing,
    durationUs,
    bounds,
    parts,
    partStarts,
    partListeners,
    forwarded,
    resources: { materials: [...materials].sort(), meshes: [...meshes].sort(), fields: [...fields].sort() },
  })
}
