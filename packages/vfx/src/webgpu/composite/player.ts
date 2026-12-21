import { Group, type Camera, type WebGPURenderer, type Scene, type RenderTarget } from 'three/webgpu'
import { check } from '../../error.ts'
import { createGeometryCache } from '../geometry/index.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import type { PreparedSimulation } from './simulation.ts'
import type { AuthoredEffect } from './definition.ts'
import { startPlay, type EffectStart, type EffectHandle } from './play.ts'
import type { DrawStats } from '../renderer.ts'
export type { EffectHandle, EffectStart } from './play.ts'
export type { SignalCue, LayerWindow, TimelineCue } from './timeline.ts'
export interface EffectPlayerOptions {
  readonly scene: Scene
  readonly camera?: Camera
  readonly renderer?: WebGPURenderer
  readonly maxPlays?: number
  readonly targets?: readonly (RenderTarget | null)[]
  readonly signal?: AbortSignal
}
export interface EffectPlayer {
  readonly root: Group
  readonly active: number
  readonly sharedGeometries: number
  readonly disposed: boolean
  play(options?: EffectStart): EffectHandle
  update(dt: number): DrawStats | undefined
  dispose(): Promise<void>
}
export async function createEffectPlayer(
  effect: AuthoredEffect,
  options: EffectPlayerOptions,
): Promise<EffectPlayer> {
  const { scene, camera, renderer, maxPlays = 1, targets, signal } = options
  signal?.throwIfAborted()
  check(Number.isSafeInteger(maxPlays) && maxPlays >= 1, '/maxPlays', 'expected a positive integer')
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
  try {
    if (effect.simulation) {
      check(renderer && camera, '/simulation', 'renderer and camera required')
      simulation = await effect.simulation.prepare(effect.simulation, {
        scene,
        camera,
        renderer,
        maxPlays,
        targets,
        signal,
      })
      root.add(simulation.root)
    }
    scene.add(root)
  } catch (error) {
    await simulation?.dispose()
    releaseDrawResources([cache, () => detachGroup(root)], error)
  }
  return {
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
        play = startPlay(effect, root, cache, simulation, options, () => plays.delete(play), renderer, camera)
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
        for (const p of plays) {
          if (p.handle.elapsed + dt >= effect.duration - Number.EPSILON * effect.duration) {
            p.handle.dispose()
          } else p.tick(dt)
        }
        return simulation?.update(dt)
      } finally {
        busy = false
      }
    },
    async dispose() {
      if (disposed) return
      available()
      disposed = true
      try {
        releaseDrawResources([...Array.from(plays, p => p.handle), cache, () => detachGroup(root)])
      } finally {
        await simulation?.dispose()
      }
    },
  }
}
