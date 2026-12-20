import { z } from 'zod'

const distance = z.number().min(0.01).max(300)
export const diffusionSchema = z.strictObject({
  format: z.literal('threert.diffusion/1'),
  distanceMm: z
    .tuple([distance, distance, distance])
    .describe('Red, green and blue diffusion lengths in mm.')
    .exactOptional(),
  millimetersPerUnit: z
    .number()
    .min(0.01)
    .max(1e6)
    .describe('Physical length of a world unit.')
    .exactOptional(),
  strength: z.number().min(0).max(1).exactOptional(),
  samples: z
    .int()
    .min(9)
    .max(129)
    .describe('Maximum taps, including the center and antipodal pairs.')
    .exactOptional(),
  depthFalloffMm: z
    .number()
    .min(0.01)
    .max(1000)
    .describe('Rejection distance from the tangent plane in mm.')
    .exactOptional(),
  normalThreshold: z
    .number()
    .min(-1)
    .max(0.99)
    .describe('Minimum accepted geometric normal dot product.')
    .exactOptional(),
})
export type DiffusionDefinition = z.input<typeof diffusionSchema>
