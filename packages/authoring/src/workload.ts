import { z } from 'zod'
import type { ParticleWorkload } from '@threert/vfx'
import { names, nonemptyNames } from './core.ts'

const area = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER)
const reads = z.int().nonnegative()
export const particleWorkloadSchema = z.strictObject({
  width: z.int().positive(),
  height: z.int().positive(),
  plays: nonemptyNames(z.int().positive()).describe('Concurrent play counts by entry effect id.'),
  pixelsPerParticle: area.describe(
    'Average rasterized area per particle per view, including transparent texels.',
  ),
  pixelsByMaterial: names(area).describe('Optional overrides by final material id.').exactOptional(),
  shaderReads: names(
    z.strictObject({
      textureReadsPerVertex: reads,
      textureReadsPerFragment: reads,
    }),
  )
    .describe('Peak static texture reads per stage from prewarming the same variants.')
    .exactOptional(),
  budget: z
    .strictObject({
      vertices: area.exactOptional(),
      fragments: area.exactOptional(),
      overdraw: area.describe('Average fragment invocations per viewport pixel.').exactOptional(),
      textureReads: area.exactOptional(),
    })
    .exactOptional(),
}) satisfies z.ZodType<ParticleWorkload>
