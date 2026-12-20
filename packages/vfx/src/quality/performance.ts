import { check, child } from '../error.ts'
import { claims, split } from './claims.ts'
import { fields, limits, type PerformanceGrant } from './grant.ts'
import {
  adaptiveBudgets,
  byKind,
  type QualityBudgets,
  type QualityCounters,
  type QualityKind,
  type QualityLimits,
} from './kinds.ts'
export {
  adaptiveBudgets,
  qualityKinds,
  type QualityBudgets,
  type QualityCounters,
  type QualityKind,
  type QualityLimits,
} from './kinds.ts'
export type { PerformanceGrant } from './grant.ts'

export interface PerformanceOptions {
  /** Unscaled per-kind ceilings. Omitted kinds inherit the adaptive limits. */
  budgets?: QualityLimits
  /** Decreasing budget and detail-distance fractions, starting at 1. */
  levels?: readonly number[]
  targetCpuMs?: number
  targetGpuMs?: number
  /** Queue completion latency is a separate signal, including other submissions. */
  targetQueueMs?: number
  /** Weight of the new observation in the exponential average. */
  smoothing?: number
  /** Recovery requires pressure below this fraction of all sampled targets. */
  restoreBelow?: number
  degradeAfter?: number
  restoreAfter?: number
  /** Minimum number of accepted observations at a new level before counting again. */
  cooldown?: number
}

export interface PerformanceLibrary {
  id: string
  priority?: number
  /** Visible units before applying budgets. Omit to compete for every kind.
   * In a supplied record, omitted kinds have no demand. */
  demand?: QualityLimits
  /** Subset of demand in the primary tier. Default is the full demand. */
  primary?: QualityLimits
  /** Physical capacities, for redistributing surplus to other libraries. */
  limits?: QualityLimits
}

export interface PerformanceTimings {
  readonly cpuMs?: number
  readonly gpuMs?: number
  readonly queueMs?: number
}
export interface PerformanceSample extends PerformanceTimings {
  readonly frame: number
}
export interface PerformanceStats {
  readonly frame: number
  readonly level: number
  readonly budgets: QualityBudgets
  readonly granted: QualityBudgets
  readonly sample?: PerformanceSample
  readonly averages: PerformanceTimings
  readonly pressure: number
  readonly bottleneck: 'none' | 'cpu' | 'gpu' | 'queue'
  readonly decision: 'hold' | 'degrade' | 'restore'
  readonly cooldown: number
  readonly above: number
  readonly below: number
  readonly accepted: number
  readonly stale: number
  readonly changes: number
}
export interface PerformancePlan {
  readonly frame: number
  readonly grants: Readonly<Record<string, PerformanceGrant>>
  readonly stats: PerformanceStats
}

/** Prior visible work is an optional demand estimate. Drawn counts would
 * permanently suppress a library following a low or zero grant. */
export function performanceDemand(stats: {
  byKind: Record<QualityKind, Pick<QualityCounters, 'visible' | 'primary'>>
}) {
  return { demand: byKind(k => stats.byKind[k].visible), primary: byKind(k => stats.byKind[k].primary) }
}

function settings(input: PerformanceOptions) {
  const path = '/performance'
  fields(input, path, [
    'budgets',
    'levels',
    'targetCpuMs',
    'targetGpuMs',
    'targetQueueMs',
    'smoothing',
    'restoreBelow',
    'degradeAfter',
    'restoreAfter',
    'cooldown',
  ])
  const {
    levels: scales = [1, 0.75, 0.5, 0.25],
    targetCpuMs = 1000 / 60,
    targetGpuMs = 1000 / 60,
    targetQueueMs = 1000 / 60,
    smoothing = 0.2,
    restoreBelow = 0.75,
    degradeAfter = 3,
    restoreAfter = 20,
    cooldown = 6,
  } = input
  const budgets = limits(input.budgets, path + '/budgets')
  check(
    Array.isArray(scales) && scales.length >= 1 && scales.length <= 32,
    path + '/levels',
    'expected 1 to 32 levels',
  )
  const levels: number[] = Array.from({ length: scales.length }, (_, i) => scales[i])
  const ladder: QualityBudgets[] = []
  for (let i = 0; i < levels.length; i++) {
    const scale = levels[i]
    check(
      Number.isFinite(scale) && scale > 0 && (i === 0 ? scale === 1 : scale < levels[i - 1]),
      child(path + '/levels', i),
      'expected strictly decreasing positive scales starting at 1',
    )
    ladder.push(Object.freeze(byKind(k => Math.ceil((budgets?.[k] ?? adaptiveBudgets[k]) * scale))))
  }
  check(Object.keys(scales).length === levels.length, path + '/levels', 'unexpected array properties')
  for (const [key, target] of Object.entries({ targetCpuMs, targetGpuMs, targetQueueMs }))
    check(Number.isFinite(target) && target > 0, child(path, key), 'expected positive milliseconds')
  check(
    Number.isFinite(smoothing) && smoothing > 0 && smoothing <= 1,
    path + '/smoothing',
    'expected a weight in (0,1]',
  )
  check(
    Number.isFinite(restoreBelow) && restoreBelow > 0 && restoreBelow < 1,
    path + '/restoreBelow',
    'expected a fraction in (0,1)',
  )
  for (const [key, n] of Object.entries({ degradeAfter, restoreAfter, cooldown }))
    check(
      Number.isSafeInteger(n) && n >= (key === 'cooldown' ? 0 : 1),
      child(path, key),
      'invalid observation count',
    )
  return {
    ladder,
    levels,
    targetCpuMs,
    targetGpuMs,
    targetQueueMs,
    smoothing,
    restoreBelow,
    degradeAfter,
    restoreAfter,
    cooldown,
  }
}

function smooth(value: number | undefined, previous: number | undefined, weight: number) {
  if (value === undefined || previous === undefined || weight === 1) return value
  return previous + (value - previous) * weight
}

/** One instance per host frame loop. No wall-clock reads, timers or shared state.
 * Frame numbers identify issued plans. Delayed observations from older levels
 * cannot drive a second decision before the new level has been measured. */
export class PerformanceController {
  readonly #options: ReturnType<typeof settings>
  #frame = 0
  #through = 0
  #level = 0
  #above = 0
  #below = 0
  #cooldown = 0
  #changes = 0
  #newLevel = false
  #accepted = 0
  #stale = 0
  #sample?: PerformanceSample
  #averages: PerformanceTimings = Object.freeze({})
  #pressure = 0
  #bottleneck: PerformanceStats['bottleneck'] = 'none'
  #decision: PerformanceStats['decision'] = 'hold'
  constructor(options: PerformanceOptions = {}) {
    this.#options = settings(options)
  }

  get level() {
    return this.#level
  }
  get frame() {
    return this.#frame
  }

  /** Supply at most one complete observation per plan. Missing clocks are
   * unsampled, never treated as a zero-duration GPU frame. */
  observe(input: PerformanceSample): boolean {
    fields(input, '/sample', ['frame', 'cpuMs', 'gpuMs', 'queueMs'])
    const { frame, cpuMs, gpuMs, queueMs } = input
    check(
      Number.isSafeInteger(frame) && frame > 0 && frame <= this.#frame,
      '/sample/frame',
      'expected an issued frame number',
    )
    check(
      cpuMs !== undefined || gpuMs !== undefined || queueMs !== undefined,
      '/sample',
      'expected a timing measurement',
    )
    check(
      gpuMs === undefined || queueMs === undefined,
      '/sample/queueMs',
      'use either GPU timestamps or queue latency',
    )
    for (const [key, value] of Object.entries({ cpuMs, gpuMs, queueMs }))
      if (value !== undefined)
        check(
          Number.isFinite(value) && value >= 0,
          child('/sample', key),
          'expected nonnegative milliseconds',
        )
    if (frame <= this.#through) {
      this.#stale++
      return false
    }
    this.#through = frame
    this.#accepted++
    // Preserve the triggering measurements in telemetry until we actually
    // observe the new level. Its first measurement starts a fresh average.
    const opt = this.#options,
      previous = this.#newLevel ? ({} as PerformanceTimings) : this.#averages
    this.#newLevel = false
    this.#sample = Object.freeze({ frame, cpuMs, gpuMs, queueMs })
    const cpu = smooth(cpuMs, previous.cpuMs, opt.smoothing)
    const gpu = smooth(gpuMs, previous.gpuMs, opt.smoothing)
    const queue = smooth(queueMs, previous.queueMs, opt.smoothing)
    this.#averages = Object.freeze({ cpuMs: cpu, gpuMs: gpu, queueMs: queue })
    const a = (cpu ?? -1) / opt.targetCpuMs,
      b = (gpu ?? -1) / opt.targetGpuMs,
      c = (queue ?? -1) / opt.targetQueueMs
    this.#bottleneck = a >= b && a >= c ? 'cpu' : b >= c ? 'gpu' : 'queue'
    this.#pressure = Math.min(Number.MAX_VALUE, Math.max(a, b, c))
    if (this.#cooldown) {
      this.#cooldown--
      return true
    }
    this.#above = this.#pressure > 1 && this.#level + 1 < opt.levels.length ? this.#above + 1 : 0
    this.#below = this.#pressure < opt.restoreBelow && this.#level > 0 ? this.#below + 1 : 0
    if (this.#above >= opt.degradeAfter || this.#below >= opt.restoreAfter) {
      const down = this.#above > 0
      this.#level += down ? 1 : -1
      this.#decision = down ? 'degrade' : 'restore'
      this.#changes++
      this.#newLevel = true
      this.#cooldown = opt.cooldown
      this.#through = this.#frame
      this.#above = this.#below = 0
    }
    return true
  }

  /** A host may tighten this frame's global ceilings, e.g. when sharing
   * the device with another scene. A tighter limit never raises a tier. */
  plan(libraries: readonly PerformanceLibrary[], ceilings?: QualityLimits): PerformancePlan {
    const rows = claims(libraries)
    const caps = limits(ceilings, '/performance/ceilings')
    const frame = this.#frame + 1,
      level = this.#level
    check(Number.isSafeInteger(frame), '/performance/frame', 'frame range exhausted')
    const base = this.#options.ladder[level],
      detailScale = this.#options.levels[level]
    const budgets = caps ? Object.freeze(byKind(k => Math.min(base[k], caps[k] ?? Infinity))) : base
    const granted = Object.freeze(byKind(k => split(rows, k, budgets[k], frame)))
    const grants: Record<string, PerformanceGrant> = Object.create(null)
    for (const row of rows)
      grants[row.id] = Object.freeze({
        library: row.id,
        frame,
        level,
        budgets: Object.freeze(row.budgets),
        detailScale,
      })
    const stats: PerformanceStats = Object.freeze({
      frame,
      level,
      budgets,
      granted,
      sample: this.#sample,
      averages: this.#averages,
      pressure: this.#pressure,
      bottleneck: this.#bottleneck,
      decision: this.#decision,
      cooldown: this.#cooldown,
      above: this.#above,
      below: this.#below,
      accepted: this.#accepted,
      stale: this.#stale,
      changes: this.#changes,
    })
    this.#frame = frame
    this.#decision = 'hold'
    return Object.freeze({ frame, grants: Object.freeze(grants), stats })
  }

  /** Start fresh after a long suspension without reusing old frame numbers. */
  reset() {
    this.#through = this.#frame
    this.#level = this.#above = this.#below = this.#cooldown = this.#pressure = 0
    this.#changes = this.#accepted = this.#stale = 0
    this.#newLevel = false
    this.#averages = Object.freeze({})
    this.#sample = undefined
    this.#bottleneck = 'none'
    this.#decision = 'hold'
  }
}
