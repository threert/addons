import {
  withRendererProbe,
  runWarmup,
  runProfile,
  type EffectProfile,
  type EffectProbe,
  type ProfileOptions,
} from '../performance/probe.ts'
import {
  Group,
  PerspectiveCamera,
  OrthographicCamera,
  type Camera,
  type WebGPURenderer,
  type Scene,
  type RenderTarget,
} from 'three/webgpu'
import type { ScenePipeline } from '../passes/scene-pipeline.ts'
import { check } from '../../error.ts'
import { createGeometryCache } from '../geometry/index.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import type { PreparedSimulation } from './simulation.ts'
import type { AuthoredEffect, EffectInputs, EffectResources } from './definition.ts'
import type { InputValues, RequiredKeys } from './inputs.ts'
import { startPlay, type EffectStart, type EffectHandle } from './play.ts'
import type { DrawStats } from '../renderer.ts'
export type { EffectHandle, EffectStart } from './play.ts'
export type { SignalCue, LayerWindow, TimelineCue } from './timeline.ts'
export interface EffectPlayerOptions {
  readonly scene: Scene
  readonly camera?: Camera
  readonly renderer?: WebGPURenderer
  readonly pipeline?: ScenePipeline
  readonly maxPlays?: number
  readonly targets?: readonly (RenderTarget | null)[]
  readonly signal?: AbortSignal
}
type ProbeOptions<I extends EffectInputs, R extends keyof I> = EffectStart<I, R> & {
  duration?: number
  compute?: (dt: number) => void
  render?: () => void
  postprocess?: () => void
}
type ProbeArgs<I extends EffectInputs, R extends keyof I, T> = [R] extends [never]
  ? [options?: ProbeOptions<I, R> & T]
  : [options: ProbeOptions<I, R> & T]
export interface EffectPlayer<I extends EffectInputs = EffectInputs, R extends keyof I = never> {
  readonly root: Group
  readonly active: number
  readonly sharedGeometries: number
  readonly disposed: boolean
  play(
    ...args: [R] extends [never] ? [options?: EffectStart<I>] : [options: EffectStart<I, R>]
  ): EffectHandle<I>
  warmup(...args: ProbeArgs<I, R, { times?: readonly number[] }>): Promise<void>
  profile(...args: ProbeArgs<I, R, ProfileOptions>): Promise<EffectProfile>
  update(dt: number): DrawStats | undefined
  dispose(): Promise<void>
}
export function createEffectPlayer<I extends EffectInputs>(
  effect: AuthoredEffect<I>,
  options: EffectPlayerOptions,
): Promise<EffectPlayer<InputValues<I>, RequiredKeys<I>>>
export async function createEffectPlayer(
  effect: AuthoredEffect,
  options: EffectPlayerOptions,
): Promise<EffectPlayer> {
  const { scene, camera, renderer, pipeline, maxPlays = 1, targets, signal } = options
  signal?.throwIfAborted()
  check(!pipeline?.disposed, '/pipeline', 'pipeline disposed')
  check(Number.isSafeInteger(maxPlays) && maxPlays >= 1, '/maxPlays', 'expected a positive integer')
  const view = { renderer, camera, pipeline }
  let resources: EffectResources | undefined
  const root = new Group(),
    cache = createGeometryCache()
  const plays = new Set<ReturnType<typeof startPlay>>()
  let simulation: PreparedSimulation | undefined,
    disposed = false,
    busy = false
  function available() {
    check(!disposed, '/player', 'disposed')
    check(!busy, '/player', 'reentrant playback')
  }
  async function close(...errors: unknown[]) {
    try {
      releaseDrawResources([...Array.from(plays, p => p.handle), cache, () => detachGroup(root)])
    } catch (error) {
      errors.push(error)
    }
    for (const owner of [simulation, resources]) {
      try {
        await owner?.dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    resources = undefined
    simulation = undefined
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, 'Failed to release effect player')
  }
  try {
    if (effect.prepare) {
      const prepared = await effect.prepare({ ...view, scene, signal })
      check(typeof prepared?.dispose === 'function', '/prepare', 'expected disposable resources')
      resources = prepared
    }
    if (effect.simulation) {
      check(renderer && camera, '/simulation', 'renderer and camera required')
      simulation = await effect.simulation.prepare(effect.simulation, {
        scene,
        camera,
        renderer,
        maxPlays,
        pipeline,
        targets,
        signal,
      })
      root.add(simulation.root)
    }
    signal?.throwIfAborted()
    check(!pipeline?.disposed, '/pipeline', 'pipeline disposed')
    scene.add(root)
  } catch (error) {
    await close(error)
    throw error
  }
  // Borrow prepared resources and run one temporary play without changing the live clock.
  async function probe<T>(options: ProbeOptions<EffectInputs, never>, run: (p: EffectProbe) => Promise<T>) {
    available()
    check(!plays.size, '/probe', 'expected an idle player')
    check(renderer && camera, '/probe', 'expected a renderer and camera')
    const {
      duration = Number.isFinite(effect.duration) ? effect.duration : 3,
      compute,
      render,
      postprocess,
      ...start
    } = options
    check(duration <= effect.duration, '/probe/duration', 'cannot exceed the effect duration')
    busy = true
    try {
      return await withRendererProbe(renderer, async () => {
        const play = startPlay({ ...effect, holdAt: undefined }, root, cache, simulation, start, () => {}, {
          ...view,
          resources,
        })
        try {
          return await run({
            renderer,
            duration,
            update(dt) {
              play.tick(dt)
            },
            compute:
              simulation || compute
                ? dt => {
                    simulation?.update(dt)
                    compute?.(dt)
                  }
                : undefined,
            postprocess,
            render:
              render ??
              (() => {
                if (!pipeline) return renderer.render(scene, camera)
                check(
                  camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera,
                  '/probe/camera',
                  'expected a perspective or orthographic camera',
                )
                pipeline.render({ scene, camera })
              }),
          })
        } finally {
          play.handle.dispose()
          simulation?.update(0)
        }
      })
    } finally {
      busy = false
    }
  }
  return {
    warmup({ times, ...options } = {}) {
      return probe(options, p => runWarmup(p, times))
    },
    profile({ stages, ...options } = {}) {
      return probe(options, p => runProfile(p, { stages }))
    },
    root,
    get active() {
      return plays.size
    },
    get sharedGeometries() {
      return cache.size
    },
    get disposed() {
      return disposed
    },
    play(options = {}) {
      available()
      check(plays.size < maxPlays, '/plays', 'exceeded concurrent play limit')
      busy = true
      try {
        let play: ReturnType<typeof startPlay>
        play = startPlay(effect, root, cache, simulation, options, () => plays.delete(play), {
          ...view,
          resources,
        })
        plays.add(play)
        return play.handle
      } finally {
        busy = false
      }
    },
    update(dt) {
      available()
      check(Number.isFinite(dt) && dt >= 0, '/dt', 'expected nonnegative seconds')
      busy = true
      try {
        if (effect.loop && plays.size) {
          check(dt / effect.duration <= 4096, '/dt', 'too many loops in one update')
          if (!simulation) {
            for (const p of plays) p.advanceLoop(dt)
            return undefined
          }
        }
        // Simulation slots share a clock. Advance to the nearest boundary
        // before releasing a slot or starting another cycle at time zero.
        let left = dt,
          advanced = 0
        do {
          let step = left,
            scale = dt
          if (simulation) for (const p of plays) step = Math.min(step, p.remaining)
          let finished: ReturnType<typeof startPlay>[] | undefined
          let stats: DrawStats | undefined
          try {
            for (const p of plays) {
              try {
                p.tick(step)
              } finally {
                if (p.remaining === 0) {
                  finished ??= []
                  finished.push(p)
                  scale = Math.max(scale, p.handle.elapsed)
                }
              }
            }
            stats = simulation?.update(step)
            if (!finished) return stats
            for (const p of finished) p.finish()
          } catch (error) {
            if (!finished) throw error
            releaseDrawResources(
              finished.map(p => p.handle),
              error,
            )
          }
          advanced += step
          left = dt - advanced
          // Rounding at a cycle boundary must not produce another time-zero update.
          if (!plays.size || left <= Number.EPSILON * scale) return simulation?.update(0)
        } while (left > 0)
        return undefined
      } finally {
        busy = false
      }
    },
    async dispose() {
      if (disposed) return
      available()
      disposed = true
      await close()
    },
  }
}
