import { z } from 'zod'

const vector = (min: number, max: number) => {
  const component = z.number().min(min).max(max)
  return z.tuple([component, component, component])
}
const radiance = vector(0, 65504)
const coefficient = z.number().min(0).max(1e4)

/** Optical coefficients only. GPU storage, world bounds and depth belong to the scene. */
export const volumeSchema = z.strictObject({
  format: z.literal('threert.volume/1'),
  steps: z.int().min(1).max(512).describe('Midpoints per visible camera segment.').exactOptional(),
  shadowSteps: z
    .int()
    .min(0)
    .max(32)
    .describe('Samples toward the light. Zero disables self-shadowing.')
    .exactOptional(),
  densityScale: coefficient.exactOptional(),
  extinction: coefficient.describe('Extinction per metre at unit density.').exactOptional(),
  albedo: vector(0, 1).exactOptional(),
  emission: radiance.describe('Linear RGB emission per metre at unit density.').exactOptional(),
  flame: radiance.describe('Emission per metre at unit tracer, cold end.').exactOptional(),
  hot: radiance.describe('Emission per metre at unit tracer, hot end.').exactOptional(),
  temperatureScale: coefficient.exactOptional(),
  ambient: radiance.exactOptional(),
  lightDirection: vector(-1e6, 1e6)
    .refine(d => Math.hypot(...d) >= 1e-6, 'Expected length >= 1e-6')
    .describe('World direction from medium toward light.')
    .exactOptional(),
  lightColor: radiance.exactOptional(),
  anisotropy: z.number().min(-0.95).max(0.95).describe('Henyey-Greenstein asymmetry.').exactOptional(),
})
export type VolumeDefinition = z.input<typeof volumeSchema>
