import { z } from 'zod'
import { id, nonemptyNames } from './core.ts'

/** A point-bearing signal on an already compiled, persistent effect. */
export const burstEffectSchema = z.strictObject({
  signal: id,
  position: id.describe('Signal field of type point3. Defaults to point.').exactOptional(),
  seed: z.uint32().describe('Shared playback seed. Each occurrence keeps its own id.').exactOptional(),
  maxActivations: z
    .int()
    .min(1)
    .max(4096)
    .describe('Maximum overlapping hits per cell, within pool capacity.')
    .exactOptional(),
  priority: z.number().describe('Renderer priority for every receiver of this effect.').exactOptional(),
})

export const burstServiceSchema = z
  .strictObject({
    cellSize: z.number().positive().describe('Edge of a cubic world-space cell.'),
    maxCells: z.int().min(1).max(4096),
    maxPending: z.int().min(1).max(65536),
    idleSeconds: z
      .number()
      .nonnegative()
      .max(9007199254)
      .describe('Retire empty receivers after this delay.')
      .exactOptional(),
    eventHistory: z
      .int()
      .nonnegative()
      .max(65536)
      .describe('Recently completed identities retained for duplicate checks.')
      .exactOptional(),
    effects: nonemptyNames(burstEffectSchema),
  })
  .meta({ title: 'ThreeRT spatial burst service' })

export type BurstEffectProfile = z.infer<typeof burstEffectSchema>
export type BurstServiceProfile = z.infer<typeof burstServiceSchema>
