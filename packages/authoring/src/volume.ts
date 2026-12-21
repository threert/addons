import { z } from 'zod'

const vector = (min: number, max: number) => {
  const component = z.number().min(min).max(max)
  return z.tuple([component, component, component])
}
const radiance = vector(0, 65504)
const coefficient = z.number().min(0).max(1e4)

/** Optical coefficients only. GPU storage, world bounds and depth belong to the scene. */
export const volumeSchema = z
  .strictObject({
    format: z.literal('threert.volume/1'),
    steps: z.int().min(1).max(512).describe('Midpoints per visible camera segment.').exactOptional(),
    shadowSteps: z
      .int()
      .min(0)
      .max(32)
      .describe('Samples toward the directional light. Zero disables its self-shadowing.')
      .exactOptional(),
    pointPosition: vector(-1e12, 1e12).describe('Point light position in world metres.').exactOptional(),
    pointIntensity: radiance
      .describe('Linear RGB radiant intensity with inverse-square falloff. Zero disables the point light.')
      .exactOptional(),
    pointRadius: z
      .number()
      .min(1e-4)
      .max(1e6)
      .describe('Minimum point light falloff distance in metres. The phase becomes isotropic at the centre.')
      .exactOptional(),
    pointShadowSteps: z
      .int()
      .min(0)
      .max(32)
      .describe('Samples to the point light or box exit, whichever is nearer.')
      .exactOptional(),
    emissionSteps: z
      .int()
      .min(0)
      .max(5)
      .describe('Samples per axis direction to scatter emission from the medium. Zero disables this path.')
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
  .refine(p => (p.shadowSteps ?? 0) + (p.pointShadowSteps ?? 0) + 6 * (p.emissionSteps ?? 0) <= 32, {
    message: 'Expected shadowSteps + pointShadowSteps + 6 * emissionSteps <= 32',
  })
  .describe(
    'At most 32 light-path samples per camera step. Add shadowSteps, pointShadowSteps and six times emissionSteps.',
  )
export type VolumeDefinition = z.input<typeof volumeSchema>
