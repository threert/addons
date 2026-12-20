import type { Vec3 } from '../../src/types.ts'

export const count = 32,
  width = 640,
  height = 320,
  steps = 24,
  dt = 1 / 60
export const modes = ['separate', 'shared', 'batched', 'planned'] as const
export type Mode = (typeof modes)[number]
export const scenes = ['sync', 'cluster'] as const
export type Scene = (typeof scenes)[number]

export function settings(mode: Mode) {
  const merging = mode === 'batched' || mode === 'planned'
  return {
    maxPlays: count,
    maxParticles: 65536,
    ...(mode === 'separate' && { batchSubmissions: false }),
    pool: {
      mode: 'auto' as const,
      eventCapacity: 4096,
      maxActivations: 1,
      batching: merging,
      ...(mode === 'planned' && { concurrency: { expectedPlays: count } }),
    },
  }
}

/** Original placements and seeds. Phase offsets come from play times,
 * leaving the authored launch intervals (including 1/300 s) untouched. */
export function player(scene: Scene, i: number) {
  const origin: Vec3 =
    scene === 'cluster'
      ? [((i % 8) - 3.5) * 1.15, (Math.floor(i / 8) - 1.5) * 1.12, (((13 * i) % 17) - 8) * 0.04]
      : [6 * (i % 16) - 45, 6 * Math.floor(i / 16) - 21, 0]
  return { origin, seed: 773 + i }
}
export const keys = ['FX_Starblade_GroundArc', 'FX_Starblade_Slash'] as const
export const slash = keys[1]
