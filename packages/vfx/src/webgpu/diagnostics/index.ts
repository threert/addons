import { check } from '../../error.ts'
import { explainError, type Diagnostic } from '../../diagnostics/errors.ts'
import { detached, fields, integer } from '../../diagnostics/json.ts'
import type { SnapshotOptions } from '../../diagnostics/snapshot.ts'
import type { PerformanceSample, PerformanceStats } from '../../quality/performance.ts'
import type { DrawFrame, RenderPlay } from '../contracts.ts'
import type { DrawStats, VfxRenderer } from '../renderer.ts'
import { drawSnapshot, type DiagnosticContext, type DrawSnapshot } from './frame.ts'
import { controller, timing } from './telemetry.ts'
import { masks } from './visibility.ts'

export type { DiagnosticContext, DrawSnapshot } from './frame.ts'
export type { LayerObservation } from './visibility.ts'
export {
  readPoolSnapshot,
  readEmitterSnapshot,
  type PoolSnapshot,
  type PoolSnapshotOptions,
  type EmitterSnapshot,
} from './pool.ts'

export interface DiagnosticsOptions extends SnapshotOptions {
  /** Number of immutable draws and errors to retain independently. Default 16. */
  readonly history?: number
}

export interface RuntimeFailure {
  readonly phase: 'load' | 'play' | 'update' | 'draw' | 'snapshot' | 'dispose'
  readonly generation: number
  readonly afterSequence: number
  readonly error: Diagnostic
}

export interface DiagnosticReport {
  readonly version: 1
  readonly frames: readonly DrawSnapshot[]
  readonly failures: readonly RuntimeFailure[]
  readonly evicted: { readonly frames: number; readonly failures: number }
}

/** One optional recorder per runtime. Retain only JSON, without a reference to
 * the renderer, play handles, camera, GPU resources or host callbacks. */
export class VfxDiagnostics {
  readonly #history: number
  readonly #options: SnapshotOptions
  #sequence = 0
  #frames: DrawSnapshot[] = []
  #failures: RuntimeFailure[] = []
  #evictedFrames = 0
  #evictedFailures = 0

  constructor(options: DiagnosticsOptions = {}) {
    fields(options, '/diagnostics', ['history', 'samples', 'eventLimit'])
    const { history = 16, samples = 0, eventLimit = 256 } = options
    this.#history = integer(history, '/diagnostics/history', 1, 4096)
    this.#options = {
      samples: integer(samples, '/diagnostics/samples', 0, 65536),
      eventLimit: integer(eventLimit, '/diagnostics/eventLimit', 0, 65536),
    }
  }
  get latest(): DrawSnapshot | undefined {
    return this.#frames.at(-1)
  }
  get nextSequence() {
    return this.#sequence + 1
  }

  report(): DiagnosticReport {
    return Object.freeze({
      version: 1,
      frames: Object.freeze(this.#frames.slice()),
      failures: Object.freeze(this.#failures.slice()),
      evicted: Object.freeze({ frames: this.#evictedFrames, failures: this.#evictedFailures }),
    })
  }

  clear() {
    this.#frames = []
    this.#failures = []
    this.#evictedFrames = this.#evictedFailures = 0
    // Keep the sequence monotonic so a delayed timer cannot match a new frame by accident.
  }

  captureError(error: unknown, phase: RuntimeFailure['phase'], generation = 0) {
    check(
      ['load', 'play', 'update', 'draw', 'snapshot', 'dispose'].includes(phase),
      '/diagnostics/phase',
      'unknown operation',
    )
    integer(generation, '/diagnostics/generation', 0)
    const failure = Object.freeze({
      phase,
      generation,
      afterSequence: this.#sequence,
      error: explainError(error),
    })
    if (this.#failures.length === this.#history) {
      this.#failures.shift()
      this.#evictedFailures++
    }
    this.#failures.push(failure)
    return failure
  }

  /** Pair observations by frame number, even when queue completion is delayed.
   * False means the draw is absent, ambiguous, or already has this observation. */
  attachTiming(sample: PerformanceSample) {
    timing(sample)
    return this.#attach(sample.frame, 'timing', sample)
  }
  attachPerformance(stats: PerformanceStats) {
    controller(stats)
    return this.#attach(stats.frame, 'performance', stats)
  }
  #attach(frame: number, key: 'timing' | 'performance', value: PerformanceSample | PerformanceStats) {
    const matches = (f: DrawSnapshot) => (f.stats.quality.performance?.frame ?? f.sequence) === frame
    const i = this.#frames.findLastIndex(matches)
    const previous = this.#frames[i]
    if (!previous || previous[key] || this.#frames.findIndex(matches) !== i) return false
    if (key === 'performance') {
      const grant = previous.stats.quality.performance
      if (grant)
        check(
          grant.level === (value as PerformanceStats).level,
          '/performance/level',
          'grant and controller level disagree',
        )
    }
    this.#frames[i] = Object.freeze({ ...previous, [key]: detached(value) })
    return true
  }

  /** Invoke the actual renderer exactly once. Host timings stop before
   * snapshot generation and exclude the host's subsequent scene render. */
  draw(
    graphics: VfxRenderer,
    frame: DrawFrame,
    input: readonly RenderPlay[] | (() => readonly RenderPlay[]),
    context: DiagnosticContext = {},
  ): DrawStats {
    fields(context, '/diagnostics/context', ['generation', 'dt', 'root', 'views'])
    const { generation = 0, dt } = context
    integer(generation, '/diagnostics/context/generation', 0)
    if (dt !== undefined)
      check(Number.isFinite(dt) && dt >= 0, '/diagnostics/context/dt', 'expected nonnegative seconds')
    if (context.root !== undefined)
      check(context.root?.isObject3D, '/diagnostics/context/root', 'expected a scene object')
    if (context.views !== undefined)
      check(
        typeof context.views?.get === 'function',
        '/diagnostics/context/views',
        'expected a map of play handles',
      )
    const { frame: observed, masked } = masks(frame)
    let producerMs = 0,
      producing = false,
      plays: readonly RenderPlay[] = []
    const trace = graphics.quality.trace
    graphics.quality.trace = true
    try {
      const start = performance.now()
      const stats = graphics.draw(() => {
        if (typeof input !== 'function') return (plays = input)
        producing = true
        const begin = performance.now()
        plays = input()
        producerMs = performance.now() - begin
        producing = false
        return plays
      }, observed)
      const drawMs = Math.max(0, performance.now() - start - producerMs)
      try {
        const row = drawSnapshot(
          ++this.#sequence,
          graphics,
          frame,
          plays,
          stats,
          context,
          this.#options,
          masked,
          { producerMs, drawMs },
        )
        if (this.#frames.length === this.#history) {
          this.#frames.shift()
          this.#evictedFrames++
        }
        this.#frames.push(row)
      } catch (error) {
        // A failed observer must never turn a successful submission into a retry.
        this.captureError(error, 'snapshot', generation)
      }
      return stats
    } catch (error) {
      this.captureError(error, producing ? 'update' : 'draw', generation)
      throw error
    } finally {
      graphics.quality.trace = trace
    }
  }
}
