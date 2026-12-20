import { ticks } from '../compiler.ts'
import { check, child } from '../error.ts'
import { record } from '../source.ts'
import type { EffectInstance } from '../types.ts'
import {
  demand,
  estimate,
  label,
  measure,
  performanceClaims,
  playPriority,
  prepareEffect,
  type AdaptiveEffect,
  type AdaptivePlay,
  type Demand,
  type Forecast,
  type PlayImportance,
  type PreparedEffect,
} from '../quality/adaptive.ts'
import { fields, limits } from '../quality/grant.ts'
import { byKind, qualityKinds, type QualityLimits } from '../quality/kinds.ts'
import {
  PerformanceController,
  type PerformanceGrant,
  type PerformanceLibrary,
  type PerformanceOptions,
  type PerformanceSample,
  type PerformanceStats,
} from '../quality/performance.ts'
import { withAdaptiveRequests } from '../quality/protected.ts'
import { capClaims, maxClaims } from '../quality/claims.ts'
import type { DrawFrame } from './contracts.ts'
import { releaseDrawResources } from './release.ts'
import type { DrawStats } from './renderer.ts'
import type { Playback, VfxRuntime } from './runtime.ts'
import { AdaptiveLights } from './adaptive-lights.ts'

export type { AdaptiveEffect, AdaptivePlay, AdaptiveTier, PlayImportance } from '../quality/adaptive.ts'

export interface AdaptiveWorld {
  /** Borrowed, already prepared runtime. Keep the same generation while bound. */
  readonly runtime: VfxRuntime
  /** Optional admission ceiling, capped by runtime.maxPlays. */
  readonly maxPlays?: number
}
export interface AdaptiveQualityOptions {
  readonly worlds: Readonly<Record<string, AdaptiveWorld>>
  readonly effects: Readonly<Record<string, AdaptiveEffect>>
  readonly performance?: PerformanceOptions
  readonly maxPlays?: number
}
export type AdaptivePlayback = Playback & { importance?: PlayImportance }
export type AdaptiveFrameOptions = Omit<Partial<DrawFrame>, 'performance'>
export interface AdaptiveFrame {
  readonly frame: number
  readonly stats: PerformanceStats
  /** Managed plays at frame admission, including any finishing this update. */
  readonly plays: readonly AdaptivePlay[]
  readonly grants: Readonly<Record<string, PerformanceGrant>>
  readonly draws: Readonly<Record<string, DrawStats>>
}

interface World {
  readonly key: string
  readonly runtime: VfxRuntime
  readonly generation: number
  readonly maxPlays: number
  readonly tracks: Map<string, Track>
}
interface Track {
  readonly info: Omit<AdaptivePlay, 'desiredTier' | 'hiddenLayers'>
  readonly world: World
  readonly effect: PreparedEffect
  readonly rank: number
  prior?: { hidden: readonly string[]; row: Demand; forecast: Forecast }
}

function prepareWorlds(input: AdaptiveQualityOptions['worlds']) {
  const worlds = new Map<string, World>(),
    seen = new Set<VfxRuntime>()
  record(input, '/adaptive/worlds')
  for (const [key, config] of Object.entries(input)) {
    const path = child('/adaptive/worlds', key)
    label(key, path)
    fields(config, path, ['runtime', 'maxPlays'])
    const runtime = config.runtime
    check(
      runtime?.graphics && !runtime.graphics.disposed && !runtime.disposed,
      path + '/runtime',
      'expected a live, prepared runtime',
    )
    check(!seen.has(runtime), path + '/runtime', 'duplicate runtime')
    const { maxPlays = runtime.maxPlays } = config
    check(
      Number.isSafeInteger(maxPlays) && maxPlays > 0 && maxPlays <= runtime.maxPlays,
      path + '/maxPlays',
      'expected a positive count within the runtime capacity',
    )
    seen.add(runtime)
    worlds.set(key, { key, runtime, maxPlays, generation: runtime.generation, tracks: new Map() })
  }
  check(worlds.size > 0, '/adaptive/worlds', 'expected at least one prepared runtime')
  return worlds
}

function display(track: Track, level: number): AdaptivePlay {
  const { info, effect } = track
  return Object.freeze({
    ...info,
    desiredTier: effect.desired(level, info.importance),
    hiddenLayers: effect.hidden(info.tier, level, info.importance),
  })
}

function prepare(world: World, level: number, plays: AdaptivePlay[], frame: number) {
  const { runtime, tracks } = world
  const hard = runtime.graphics!.limits
  const claims: PerformanceLibrary[] = []
  const extra = byKind(() => 0),
    pending = byKind(() => 0)
  const guarded = new Map<string, ReadonlySet<string>>()
  const hidden = new Map<string, readonly string[]>()
  for (const [play, track] of tracks) {
    const info = display(track, level)
    plays.push(info)
    const mask = info.hiddenLayers
    if (mask.length) hidden.set(play, mask)
    if (track.effect.protectedLayers.size) guarded.set(play, track.effect.protectedLayers)
    // One activation per authored track predicts the first draw and any
    // change of mask. Subsequent plans use visible demand before grants.
    const previous = track.prior
    const same = previous?.hidden === mask
    const forecast = same ? previous.forecast : estimate(track.effect, info.tier, mask)
    const row = same ? previous.row : forecast
    claims.push(...performanceClaims(info.id, track.rank, row, hard, forecast, extra, pending))
    track.prior = { hidden: mask, row: demand(), forecast }
  }
  if (qualityKinds.some(k => extra[k])) {
    claims.push({ id: 'extra/' + world.key, demand: extra, primary: {}, priority: -1, limits: hard })
  }
  if (qualityKinds.some(k => pending[k])) {
    claims.push({ id: 'signal/' + world.key, demand: pending, primary: {}, priority: -2, limits: hard })
  }
  // Direct host plays remain under their own handles. Count their physical
  // occupancy and let them compete for the shared budget as one extra group.
  if (runtime.activeCount > tracks.size) claims.push({ id: 'host/' + world.key, limits: hard })
  return { world, claims: capClaims(claims, hard, frame), guarded, hidden }
}

function draw(
  batch: ReturnType<typeof prepare>,
  dt: number,
  options: AdaptiveFrameOptions,
  performance: PerformanceGrant,
) {
  const { runtime, tracks } = batch.world
  const quality = runtime.graphics!.quality
  const visible = batch.hidden.size
    ? (id: string, key: string) =>
        !batch.hidden.get(id)?.includes(key) && (options.visible?.(id, key) ?? true)
    : options.visible
  return withAdaptiveRequests(
    quality,
    batch.guarded,
    (group, kind, count, primary, priority) => {
      const track = typeof group === 'string' && tracks.get(group)
      if (track) measure(track.prior!.row, kind, count, primary, priority)
    },
    () => runtime.update(dt, { ...options, visible, performance }),
  )
}

function ceilings(dt: number, options: AdaptiveFrameOptions): QualityLimits {
  check(
    Number.isFinite(dt) && dt >= 0 && Number.isSafeInteger(ticks(dt)),
    '/deltaSeconds',
    'invalid delta time',
  )
  check(!('performance' in options), '/frame/performance', 'adaptive quality owns the global grant')
  const { clock, step, budget, budgets, quality } = options
  check(
    (clock === undefined || Number.isFinite(clock)) &&
      (step === undefined || (Number.isFinite(step) && step >= 0)),
    '/frame',
    'invalid clock or step',
  )
  check(
    quality === undefined || quality === 'adaptive' || quality === 'full',
    '/frame/quality',
    'invalid quality mode',
  )
  check(
    budget === undefined || (Number.isSafeInteger(budget) && budget >= 0),
    '/frame/budget',
    'expected a nonnegative integer',
  )
  const caps = limits(budgets, '/frame/budgets') ?? {}
  if (budget !== undefined && caps.particles === undefined) caps.particles = budget
  return caps
}

/** Coordinates simultaneous plays on prewarmed libraries. Admissions may
 * choose a cheaper simulation. Live handles keep their original simulation,
 * events and resources across every change in visibility and draw budget. */
export class AdaptiveQuality {
  readonly #worlds: Map<string, World>
  readonly #effects = new Map<string, PreparedEffect>()
  readonly #plays = new Map<EffectInstance, Track>()
  readonly #controller: PerformanceController
  readonly #lights = new AdaptiveLights()
  readonly #maxPlays: number
  #next = 0
  #disposed = false
  #busy = false

  constructor(input: AdaptiveQualityOptions) {
    fields(input, '/adaptive', ['worlds', 'effects', 'performance', 'maxPlays'])
    this.#controller = new PerformanceController(input.performance)
    this.#worlds = prepareWorlds(input.worlds)
    record(input.effects, '/adaptive/effects')
    for (const [key, value] of Object.entries(input.effects)) {
      this.#effects.set(
        key,
        prepareEffect(key, value, (tier, path) => {
          const world = this.#worlds.get(tier.world)
          check(world, path + '/world', 'unknown runtime ' + tier.world)
          return world.runtime.program(tier.effect)
        }),
      )
    }
    check(this.#effects.size > 0, '/adaptive/effects', 'expected at least one effect')
    // The controller supports 4096 claims. Allow two per managed play, plus
    // three per runtime for newly visible work, signals and direct plays.
    const capacity = [...this.#worlds.values()].reduce((n, w) => n + w.maxPlays, 0)
    const maximum = Math.floor((maxClaims - 3 * this.#worlds.size) / 2)
    const { maxPlays = Math.min(capacity, maximum) } = input
    check(
      Number.isSafeInteger(maxPlays) && maxPlays > 0 && maxPlays <= maximum,
      '/adaptive/maxPlays',
      'expected a positive count up to ' + maximum,
    )
    this.#maxPlays = Math.min(capacity, maxPlays)
  }

  get level() {
    return this.#controller.level
  }
  get frame() {
    return this.#controller.frame
  }
  get maxPlays() {
    return this.#maxPlays
  }
  get activeCount() {
    this.#reap()
    return this.#plays.size
  }
  get disposed() {
    return this.#disposed
  }

  #reap() {
    for (const [handle, track] of this.#plays) {
      if (handle.state === 'disposed' || handle.state === 'stopped') {
        this.#plays.delete(handle)
        track.world.tracks.delete(track.info.play)
      }
    }
  }

  #run<T>(work: () => T): T {
    check(!this.#disposed && !this.#busy, '/adaptive', 'coordinator disposed or busy')
    for (const { key, runtime, generation } of this.#worlds.values()) {
      check(
        !runtime.disposed && runtime.generation === generation && !runtime.graphics?.disposed,
        child('/adaptive/worlds', key),
        'runtime replaced or disposed',
      )
    }
    this.#reap()
    this.#busy = true
    try {
      return work()
    } finally {
      this.#busy = false
    }
  }

  play(name: string, options: AdaptivePlayback = {}): EffectInstance {
    return this.#run(() => this.#admit(name, options))
  }

  #admit(name: string, options: AdaptivePlayback) {
    const effect = this.#effects.get(name)
    check(effect, '/play/name', 'unknown adaptive effect ' + name)
    check(this.#plays.size < this.#maxPlays, '/plays', 'exceeded adaptive play limit')
    const { importance = 'normal', priority = 0, ...input } = options
    const rank = playPriority(importance, priority)
    const choice = effect.select(this.level, importance, key => {
      const w = this.#worlds.get(key)!
      return w.runtime.activeCount < w.maxPlays
    })
    check(choice, '/plays', 'no prepared tier has a free slot')
    const world = this.#worlds.get(choice.world)!
    const handle = world.runtime.play(choice.effect, { ...input, priority: rank })
    const play = world.runtime.playId(handle)
    if (!play) {
      handle.dispose()
      throw new Error('Missing renderer play identity')
    }
    const info = { ...choice, play, id: 'cast' + ++this.#next, name, importance, priority }
    const track = { info, rank, world, effect }
    this.#plays.set(handle, track)
    world.tracks.set(play, track)
    return handle
  }

  /** A stable admission identity and the current desired level and mask. */
  route(handle: EffectInstance): AdaptivePlay | undefined {
    this.#reap()
    const track = this.#plays.get(handle)
    if (track) return display(track, this.level)
  }

  observe(input: PerformanceSample) {
    return this.#run(() => this.#controller.observe(input))
  }

  /** Submit every world once, including empty worlds so stale draws clear. */
  update(dt: number, options: AdaptiveFrameOptions = {}): AdaptiveFrame {
    return this.#run(() => {
      record(options, '/frame')
      return this.#update(dt, { ...options })
    })
  }

  #update(dt: number, options: AdaptiveFrameOptions): AdaptiveFrame {
    const caps = ceilings(dt, options)
    // Read each host budget exactly once, even when one callback changes
    // the host's settings for the next frame.
    options.budgets = caps
    const plays: AdaptivePlay[] = []
    const batches = [...this.#worlds.values()].map(world => prepare(world, this.level, plays, this.frame + 1))
    const plan = this.#controller.plan(
      batches.flatMap(batch => batch.claims),
      caps,
    )
    const grants: Record<string, PerformanceGrant> = Object.create(null)
    const draws: Record<string, DrawStats> = Object.create(null)
    try {
      for (const batch of batches) {
        const library = batch.world.key
        const budgets = byKind(k => batch.claims.reduce((n, { id }) => n + plan.grants[id].budgets[k], 0))
        const detailScale = batch.claims.length ? plan.grants[batch.claims[0].id].detailScale : 1
        const grant = Object.freeze({
          library,
          frame: plan.frame,
          level: plan.stats.level,
          budgets: Object.freeze(budgets),
          detailScale,
        })
        grants[library] = grant
        const submit = () => draw(batch, dt, options, grant)
        draws[library] = options.lamps
          ? this.#lights.collect(batch.world.runtime.graphics!.quality, library, submit)
          : submit()
      }
      this.#lights.commit(options.lamps, draws)
    } finally {
      this.#lights.reset()
      this.#reap()
    }
    return Object.freeze({
      frame: plan.frame,
      stats: plan.stats,
      plays: Object.freeze(plays),
      grants: Object.freeze(grants),
      draws: Object.freeze(draws),
    })
  }

  /** Stop only managed plays. Empty the borrowed worlds on their next draw. */
  dispose() {
    if (this.#disposed) return
    check(!this.#busy, '/adaptive', 'coordinator busy')
    this.#disposed = true
    this.#reap()
    const handles = [...this.#plays.keys()]
    this.#plays.clear()
    this.#worlds.clear()
    this.#effects.clear()
    releaseDrawResources([...handles, this.#lights])
  }
}
