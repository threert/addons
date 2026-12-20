import { check, child } from '../error.ts'
import { record } from '../source.ts'
import type { CompiledEmitter, EffectProgram } from '../types.ts'
import { outputsOf } from '../renderers/index.ts'
import { additive, reorderable } from '../stateless/batch.ts'
import { outputDiagnostics } from '../compatibility.ts'
import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import { defaultMaxParticles, maxCandidates } from './limits.ts'
import { fitsSegments, maxCommands } from './segments.ts'
import { residentMinimum } from './resident.ts'
import { bindingInterface } from './bindings.ts'
import { instanceStride, planEmitter, type ExecutionCapabilities, type ExecutionMode } from './index.ts'
import type { PoolExecutionPlan, PoolPlans, PoolPolicy } from './pool.ts'

/** Relative points per operation. A KiB means 1024 uploaded bytes.
 * The weights express preferences independent of hardware timings. */
export interface ConcurrencyWeights {
  readonly draw?: number
  readonly submit?: number
  readonly dispatch?: number
  readonly uploadKiB?: number
}
export interface ConcurrencyPolicy {
  /** Simultaneous top-level instances of this effect, bounded by maxPlays. */
  readonly expectedPlays: number
  /** Updates per second for estimating repeated launches. Defaults to 60. */
  readonly frameHz?: number
  readonly weights?: ConcurrencyWeights
}
export interface ConcurrencyEstimate {
  readonly path: PoolExecutionPlan['path']
  /** Per-layer work for one active frame. Submissions describe queue
   * pressure and may include an encoder shared with other layers. */
  readonly draws: number
  readonly submissions: number
  readonly dispatches: number
  readonly uploadBytes: number
  readonly score: number
}
export interface ConcurrencyDecision {
  readonly expectedPlays: number
  /** Includes simultaneous occurrences of the same compiled child. */
  readonly instances: number
  readonly frameHz: number
  /** Estimates for one active occurrence before quality or visibility tests. */
  readonly liveParticles: number
  readonly launchesPerFrame: number
  readonly peakSegments: number
  readonly weights: Readonly<Required<ConcurrencyWeights>>
  readonly score: number
  readonly estimates: readonly ConcurrencyEstimate[]
  readonly standardIssue?: string
  readonly reason: string
}
interface Options {
  readonly pool: PoolPolicy
  readonly maxPlays: number
  readonly maxParticles?: number
  readonly mode?: ExecutionMode
  readonly capabilities: ExecutionCapabilities
  readonly batchSubmissions?: boolean
  readonly particleMotion?: boolean
}

const path = '/pool/concurrency'
const defaults = Object.freeze({ draw: 4, submit: 2, dispatch: 0.2, uploadKiB: 1 })

export function captureConcurrency(input: ConcurrencyPolicy): ConcurrencyPolicy {
  record(input, path, ['expectedPlays', 'frameHz', 'weights'])
  check(
    Object.getPrototypeOf(input) === null || Object.getPrototypeOf(input) === Object.prototype,
    path,
    'expected a plain object',
  )
  const { expectedPlays, frameHz, weights } = input
  check(
    Number.isSafeInteger(expectedPlays) && expectedPlays > 0,
    path + '/expectedPlays',
    'expected a positive integer',
  )
  if (Object.hasOwn(input, 'frameHz'))
    check(
      frameHz !== undefined && Number.isSafeInteger(frameHz) && frameHz > 0,
      path + '/frameHz',
      'expected a positive integer',
    )
  if (Object.hasOwn(input, 'weights')) {
    const at = path + '/weights'
    record(weights, at, Object.keys(defaults))
    check(
      Object.getPrototypeOf(weights) === null || Object.getPrototypeOf(weights) === Object.prototype,
      at,
      'expected a plain object',
    )
    for (const [key, value] of Object.entries(weights))
      check(
        typeof value === 'number' && Number.isFinite(value) && value >= 0,
        child(at, key),
        'expected a nonnegative finite weight',
      )
    check(
      Object.values({ ...defaults, ...weights }).some(v => v > 0),
      at,
      'expected at least one positive weight',
    )
  }
  return Object.freeze({
    expectedPlays,
    ...(frameHz !== undefined && { frameHz }),
    ...(weights && { weights: Object.freeze({ ...weights }) }),
  })
}

interface Context {
  readonly blockedQueues: ReadonlySet<number>
  readonly curveRows: number
  readonly population: ReadonlyMap<EffectProgram, number>
  readonly schedules: WeakMap<CompiledEmitter, Load>
}

/** Ordinary material runs can span the entire library. Scan once before
 * switching any of them. A nested effect inherits the tightest candidate
 * budget of every root that can play it. */
export function concurrencyContext(counts: ReadonlyMap<EffectProgram, number>, maxActivations = 8): Context {
  const blockedQueues = new Set<number>(),
    population = new Map<EffectProgram, number>()
  const totals = new Map<EffectProgram, number>()
  let curveRows = 0
  for (const p of counts.keys())
    for (const layer of Object.values(p.layers)) {
      const specs = p.materialPlan?.specs
      if (layer.type === 'emitter') {
        for (const [, output] of outputsOf(layer.settings)) {
          curveRows += 4
          const render = specs?.[output.material]?.render
          if (
            render &&
            output.visible !== false &&
            (!additive(render) || output.sort || output.shape.kind === 'trail')
          )
            blockedQueues.add(render.queue)
        }
      }
      // Mirror the built-in mesh, arc and weapon-ribbon render queues.
      if (layer.type === 'mesh') blockedQueues.add(2)
      if (layer.type === 'arc') blockedQueues.add(10)
      if (layer.type === 'ribbon')
        blockedQueues.add(layer.settings ? specs![layer.settings.material].render.queue : 9)
    }
  function total(p: EffectProgram): number {
    const cached = totals.get(p)
    if (cached !== undefined) return cached
    let limit = 0
    for (const t of Object.values(p.tracks))
      if (t.rule.kind === 'burst') limit += p.bounds[t.key].particles * (t.rule.on ? maxActivations : 1)
    for (const part of Object.values(p.parts))
      limit += total(part.program) * (part.rule.on ? maxActivations : 1)
    totals.set(p, limit)
    return limit
  }
  function propagate(p: EffectProgram, limit: number) {
    if ((population.get(p) ?? -1) >= limit) return
    population.set(p, limit)
    for (const part of Object.values(p.parts)) propagate(part.program, limit)
  }
  for (const p of counts.keys()) propagate(p, total(p))
  return { blockedQueues, curveRows, population, schedules: new WeakMap() }
}

type Load = {
  particles: number
  launches: number
  emissions: number
  launchTimes: number
  peakEmissions: number
  peakSegments: number
  startOnly: boolean
}

/** Model one active frame. Admission still uses authored upper bounds.
 * Amortize one-shot launches over their lifetime. Repeated launches have
 * one birth per period and a mean population capped by the timeline. */
function load(
  p: EffectProgram,
  key: string,
  layer: CompiledEmitter,
  frameHz: number,
  context?: Context,
): Load {
  const prior = context?.schedules.get(layer)
  if (prior) return prior
  const life = layer.settings.lifetime
  const mean = typeof life === 'number' ? life : (life[0] + life[1]) / 2
  let particles = 0,
    launches = 0,
    emissions = 0,
    peakEmissions = 0,
    peakSegments = 1
  let startOnly = true
  const clocks = new Map<string, number>()
  for (const t of Object.values(p.tracks)) {
    const { rule, periodUs, startUs } = t
    if (rule.layer !== key || rule.kind !== 'burst') continue
    const { batches } = p.bounds[t.key]
    if (!batches) continue
    if (periodUs || startUs) startOnly = false
    const live = periodUs ? Math.min(batches, Math.max(1, (mean * 1e6) / periodUs)) : 1
    const rate = periodUs ? Math.min(batches, 1e6 / periodUs / frameHz) : Math.min(1, 1 / (mean * frameHz))
    launches += live
    particles += live * rule.count
    emissions += rate
    const upper = Math.ceil(rate)
    peakEmissions += upper
    const clock = startUs + '/' + periodUs
    clocks.set(clock, Math.max(rate, clocks.get(clock) ?? 0))
  }
  let launchTimes = 0
  for (const rate of clocks.values()) {
    launchTimes += rate
    peakSegments += Math.ceil(rate)
  }
  const result = { particles, launches, emissions, launchTimes, peakEmissions, peakSegments, startOnly }
  context?.schedules.set(layer, result)
  return result
}

type Work = Omit<ConcurrencyEstimate, 'score'>
function vertex(plan: PoolExecutionPlan, layer: CompiledEmitter, n: number, load: Load): Work {
  const groups = plan.stateless!
  const outputs = groups[0].outputs.length
  const batched = plan.batchSlots
  const draws = outputs * groups.length * (batched ? Math.ceil(n / batched) : n)
  // Compaction can dirty the active trigger prefix on a frame with births.
  // Parameters and per-burst gain can also change between those frames.
  const dynamic =
    groups.some(g => g.parameters.length) ||
    Object.values(layer.inputs ?? {}).some(v => typeof v === 'object' && ('param' in v || 'linear' in v))
  const fraction = dynamic ? 1 : Math.min(1, load.emissions)
  const bytes = plan.commandBytes * load.launches * n * fraction + 16 * (batched ?? 0) * draws
  return { path: 'stateless', draws, submissions: 0, dispatches: 0, uploadBytes: Math.ceil(bytes) }
}

/** The encoder accepts entire slots. Include preferred resident siblings
 * before testing capacity. An event graph or stage isolates the whole slot.
 * When a burst only sometimes overflows, weight its busy-frame fraction. */
function submissions(
  p: EffectProgram,
  key: string,
  plan: PoolExecutionPlan,
  n: number,
  sample: Load,
  plans: PoolPlans,
  options: Options,
  context?: Context,
) {
  const frameHz = options.pool.concurrency!.frameHz ?? 60
  const isolated = Math.ceil(n * (1 + sample.launchTimes + Object.keys(plan.outputs).length))
  if (options.batchSubmissions === false) return isolated
  let width = 0,
    spill = 0,
    initial = 0
  for (const [name, selected] of Object.entries(plans)) {
    const item = name === key ? plan : selected
    if (item.path !== 'pool') continue
    if (!fitsSegments(item, 1, 0) || item.hz > 511 * frameHz) return isolated
    const layer = p.layers[name] as CompiledEmitter
    const { peakSegments, peakEmissions, launchTimes, startOnly } = load(p, name, layer, frameHz, context)
    width += 1 + Object.keys(item.outputs).length
    if (startOnly) initial = Math.max(initial, Math.min(1, launchTimes))
    else if (fitsSegments(item, peakSegments, peakEmissions)) width += peakSegments - 1
    else spill = Math.min(1, spill + launchTimes)
  }
  if (width > maxCommands) return isolated
  const shared = Math.ceil(n / Math.floor(maxCommands / width))
  return Math.ceil((1 - spill) * shared * (1 + initial) + spill * isolated)
}

function resident(plan: PoolExecutionPlan, n: number, load: Load, submissions: number): Work {
  const views = Object.values(plan.outputs)
  const controls = views.reduce((sum, v) => sum + v.uploadedBytes, 0)
  const stages = views.reduce((sum, v) => sum + v.dispatches, 0)
  const head = plan.uploadBytes / plan.slots - plan.commandCapacity * plan.commandBytes - controls
  const { emissions, launchTimes } = load
  const segments = 1 + launchTimes
  // One integrate/scan/compact per segment, one repair per launch segment.
  const dispatches = Math.ceil(n * (3 * segments + launchTimes + stages))
  const uploadBytes = Math.ceil(n * (head * segments + emissions * plan.commandBytes + controls))
  return { path: 'pool', draws: n * views.length, submissions, dispatches, uploadBytes }
}

/** A cost preference may never migrate event owners, fixed-step operations,
 * retained data, histories or ordered draws. Ordinary geometry batches also
 * require order-independent blending with every sibling sharing the queue. */
function protectedReason(
  p: EffectProgram,
  key: string,
  layer: CompiledEmitter,
  plan: PoolExecutionPlan,
  options: Options,
) {
  if (options.pool.mode === 'required') return 'GPU execution is required'
  if (options.mode && options.mode !== 'auto') return 'Explicit execution mode'
  if (
    options.particleMotion ||
    layer.simulation ||
    plan.attachment ||
    plan.trajectory ||
    plan.depth ||
    plan.skin ||
    plan.sdf ||
    plan.hostPlane ||
    plan.maxFields ||
    plan.authoredInputs ||
    plan.channels.length ||
    plan.routes ||
    plan.eventCapacity ||
    p.definition.data ||
    p.definition.paths ||
    p.definition.surfaces ||
    Object.keys(p.definition.bindings ?? {}).length ||
    Object.keys(p.definition.signals ?? {}).length ||
    layer.settings.motion.sweep?.kind === 'wake' ||
    layer.settings.meshSelection ||
    plan.hz !== DEFAULT_SIMULATION_HZ
  )
    return 'Preserve simulation, event, channel or history ownership'
  if (
    Object.values(p.layers).some(l => l.type !== 'emitter' && l.type !== 'light') ||
    outputsOf(layer.settings).some(([, o]) => o.shape.kind === 'trail' || o.sort) ||
    !reorderable(p, key)
  )
    return 'Preserve ordered, opaque or non-additive draws'
  if (
    Object.values(p.tracks).some(
      t =>
        t.rule.layer === key &&
        (t.rule.kind !== 'burst' || t.rule.on || t.rule.until || t.rule.count >= residentMinimum),
    )
  )
    return 'Ordinary motion may require its own launch storage or signal schedule'
}

function standard(
  p: EffectProgram,
  layer: CompiledEmitter,
  n: number,
  sample: Load,
  options: Options,
  plans: PoolPlans,
  context?: Context,
): Work | string {
  const caps = options.capabilities
  const limit = options.maxParticles ?? defaultMaxParticles
  const all = Object.values(plans)
  const peak = context
    ? context.population.get(p)! * options.maxPlays
    : all.reduce((sum, plan) => sum + plan.capacity * plan.slots, 0)
  const width = all.reduce((max, plan) => Math.max(max, Object.keys(plan.outputs).length), 1)
  if (
    peak * width > maxCandidates ||
    (peak / options.maxPlays) * options.pool.concurrency!.expectedPlays > limit
  )
    return 'Ordinary instances could exceed the candidate or particle limit'
  const rows = context?.curveRows ?? all.reduce((sum, plan) => sum + Object.keys(plan.outputs).length * 4, 0)
  if (rows > caps.maxTextureDimension2D) return 'Ordinary lifetime textures could exceed device limits'
  const grown = Math.min(maxCandidates, 2 ** Math.ceil(Math.log2(peak * width)))
  if (grown * instanceStride * 4 > caps.maxBufferSize)
    return 'Ordinary instance storage could exceed device limits'
  let uploadBytes = 0,
    dispatches = 0,
    draws = 0
  for (const [, o] of outputsOf(layer.settings)) {
    if (o.visible === false) continue
    const material = p.materialPlan!.specs[o.material]
    if (context?.blockedQueues.has(material.render.queue))
      return 'Preserve the order of other draws in this render queue'
    if (
      outputDiagnostics(material, {
        output: o.shape.kind,
        limits: caps,
        ...bindingInterface(material, o.bindings),
      }).length
    )
      return 'Ordinary material streams exceed device limits'
    const capacity = Math.max(1, Math.ceil(sample.particles * n))
    const profile = { ...layer.settings, output: o }
    try {
      const projected = planEmitter(profile, {
        capacity,
        capabilities: caps,
        material,
        vertices: 4,
        curveRows: rows,
      })
      uploadBytes += projected.cost.sharedInstanceBytes + projected.cost.uploadBytes
      dispatches += Number(projected.path === 'compute')
      draws++
    } catch (error) {
      if (error instanceof RangeError) return error.message
      throw error
    }
  }
  return { path: 'standard', draws, submissions: dispatches, dispatches, uploadBytes }
}

/** A byte or device limit can force a host fallback after ranking. Preserve
 * the comparison only if it actually includes a score for that path. */
export function standardFallback(
  plan: PoolExecutionPlan,
  pointer: string,
  reason: string,
): PoolExecutionPlan {
  const { concurrency, ...previous } = plan
  const selected = concurrency?.estimates.find(e => e.path === 'standard')
  return {
    ...previous,
    path: 'standard',
    pointer,
    reason,
    ...(concurrency &&
      selected && {
        concurrency: Object.freeze({ ...concurrency, score: selected.score, reason }),
      }),
  }
}

/** Preserve the feature-first order on ties. Candidate scores are per layer,
 * so cross-layer draw merging and shared queue submits are never promised. */
export function rankExecutions(
  p: EffectProgram,
  key: string,
  original: PoolExecutionPlan,
  selected: PoolExecutionPlan,
  options: Options,
  plans: PoolPlans,
  context?: Context,
): readonly PoolExecutionPlan[] {
  const policy = options.pool.concurrency
  const normal = selected.path === original.path ? [selected] : [selected, original]
  if (!policy || selected.path === 'standard') return normal
  const layer = p.layers[key]
  if (layer.type !== 'emitter') return normal
  const { expectedPlays, frameHz = 60 } = policy
  const weights = Object.freeze({ ...defaults, ...policy.weights })
  const instances = expectedPlays * (selected.slots / options.maxPlays)
  const sample = load(p, key, layer, frameHz, context)
  if (!sample.particles) return normal
  const fixed = options.pool.stateless === true && selected.path === 'stateless'
  const candidates: { plan: PoolExecutionPlan; cost: ConcurrencyEstimate }[] = []
  function add(plan: PoolExecutionPlan, work: Work) {
    const score =
      weights.draw * work.draws +
      weights.submit * work.submissions +
      weights.dispatch * work.dispatches +
      (weights.uploadKiB * work.uploadBytes) / 1024
    check(Number.isFinite(score), path + '/weights', 'estimated cost exceeds numeric range')
    candidates.push({ plan, cost: Object.freeze({ ...work, score }) })
  }
  for (const plan of fixed ? [selected] : normal) {
    if (plan.path === 'stateless') add(plan, vertex(plan, layer, instances, sample))
    if (plan.path === 'pool')
      add(
        plan,
        resident(
          plan,
          instances,
          sample,
          submissions(p, key, plan, instances, sample, plans, options, context),
        ),
      )
  }
  const host = fixed
    ? 'Explicit stateless execution'
    : (protectedReason(p, key, layer, selected, options) ??
      standard(p, layer, instances, sample, options, plans, context))
  if (typeof host !== 'string')
    add(
      {
        ...original,
        path: 'standard',
        ...(selected.statelessIssue && {
          statelessIssue: selected.statelessIssue,
        }),
      },
      host,
    )
  candidates.sort((a, b) => a.cost.score - b.cost.score)
  const estimates = Object.freeze(candidates.map(c => c.cost))
  const winner = estimates[0]
  return candidates.map(({ plan, cost }) => {
    const reason =
      estimates.length === 1 && typeof host === 'string'
        ? host
        : cost === winner
          ? 'Lowest estimated cost for ' + expectedPlays + ' concurrent plays'
          : 'Alternative to ' + winner.path + ' at ' + expectedPlays + ' concurrent plays'
    const concurrency = Object.freeze({
      expectedPlays,
      instances,
      frameHz,
      weights,
      score: cost.score,
      estimates,
      reason,
      liveParticles: sample.particles,
      launchesPerFrame: sample.emissions,
      peakSegments: sample.peakSegments,
      ...(typeof host === 'string' && { standardIssue: host }),
    })
    return { ...plan, concurrency, ...(plan.path !== selected.path && { pointer: path, reason }) }
  })
}
