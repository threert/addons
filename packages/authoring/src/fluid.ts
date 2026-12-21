import { z } from 'zod'

const triple = (value: z.ZodNumber) => z.tuple([value, value, value])
const coordinates = triple(z.number().min(-1e6).max(1e6))
const acceleration = triple(z.number().min(-1e4).max(1e4))
const rate = z.number().min(0).max(1e4)
const box = z.strictObject({ min: coordinates, max: coordinates })
function increasing(b: z.infer<typeof box>, ctx: z.RefinementCtx) {
  for (let i = 0; i < 3; i++)
    if (Math.fround(b.min[i]) >= Math.fround(b.max[i]))
      ctx.addIssue({ code: 'custom', path: ['max', i], message: 'Expected increasing bounds in float32' })
}
const source = z.strictObject({
  position: coordinates,
  radius: z.number().min(1e-5).max(1e6),
  velocity: acceleration.describe('World-space acceleration at the sphere centre.').exactOptional(),
  density: rate.exactOptional(),
  temperature: rate.exactOptional(),
  emission: rate.exactOptional(),
  fuel: rate.describe('Fuel injected per second. Requires combustion settings.').exactOptional(),
})
const combustion = z.strictObject({
  burnRate: rate
    .describe('Fuel consumption rate in inverse seconds at full ignition. Default 3.')
    .exactOptional(),
  ignitionTemperature: rate
    .describe(
      'Burn starts above this temperature, reaching full rate at twice it. Zero ignites immediately. Default 0.2.',
    )
    .exactOptional(),
  fuelDissipation: rate
    .describe('Fuel loss rate before combustion in inverse seconds. Default 0.')
    .exactOptional(),
  heatYield: rate.describe('Temperature added per unit of fuel consumed. Default 1.').exactOptional(),
  smokeYield: rate.describe('Density added per unit of fuel consumed. Default 0.5.').exactOptional(),
  emissionYield: rate.describe('Emission added per unit of fuel consumed. Default 2.').exactOptional(),
})
const dimension = z.int().min(4).max(256)
const capacity = z.int().min(0).max(64)

/** Persist only the solver settings and default inputs. GPU state belongs to the host. */
export const fluidSchema = box
  .extend({
    format: z.literal('threert.fluid/1'),
    resolution: z.tuple([dimension, dimension, dimension]),
    hz: z.int().min(1).max(240).describe('Maximum substep duration is 1 / hz seconds.').exactOptional(),
    maxSubsteps: z.int().min(1).max(16).exactOptional(),
    pressureIterations: z.int().min(1).max(64).exactOptional(),
    maxSources: capacity.exactOptional(),
    maxObstacles: capacity.exactOptional(),
    budgetBytes: z
      .int()
      .min(1)
      .max(256 * 1024 ** 2)
      .exactOptional(),
    velocityDissipation: rate.exactOptional(),
    densityDissipation: rate.exactOptional(),
    temperatureDissipation: rate.exactOptional(),
    emissionDissipation: rate.exactOptional(),
    buoyancy: rate.describe('Upward acceleration per unit temperature.').exactOptional(),
    weight: rate.describe('Downward acceleration per unit density.').exactOptional(),
    vorticityConfinement: rate
      .describe(
        'Vortex amplification in inverse seconds. Positive values add one dispatch and 16 bytes per cell.',
      )
      .exactOptional(),
    combustion: combustion.exactOptional(),
    maxVelocity: z
      .number()
      .min(1e-4)
      .max(1e4)
      .describe('Component speed limit before pressure projection.')
      .exactOptional(),
    wind: acceleration.exactOptional(),
    sources: z
      .array(source)
      .max(64)
      .describe('Default spherical injection rates per second.')
      .exactOptional(),
    obstacles: z
      .array(box.superRefine(increasing))
      .max(64)
      .describe('Closed, axis-aligned solid volumes.')
      .exactOptional(),
  })
  .superRefine((data, ctx) => {
    increasing(data, ctx)
    const { min, max, resolution, maxSources = 8, maxObstacles = 8, budgetBytes = 128 * 1024 ** 2 } = data
    const cells = resolution[0] * resolution[1] * resolution[2]
    const spacing = resolution.map((n, i) => (max[i] - min[i]) / n)
    for (let i = 0; i < 3; i++)
      if (spacing[i] < Math.max(1e-4, Math.abs(min[i]) * 2 ** -20, Math.abs(max[i]) * 2 ** -20))
        ctx.addIssue({
          code: 'custom',
          path: ['max', i],
          message: 'Cell is too small for stable float32 world coordinates',
        })
    if (cells > 1 << 21)
      ctx.addIssue({ code: 'custom', path: ['resolution'], message: 'Expected at most 2,097,152 cells' })
    if (Math.max(...spacing) > 64 * Math.min(...spacing))
      ctx.addIssue({ code: 'custom', path: ['resolution'], message: 'Cell aspect ratio exceeds 64' })
    if ((data.sources?.length ?? 0) > maxSources)
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'Source capacity exceeded' })
    if ((data.obstacles?.length ?? 0) > maxObstacles)
      ctx.addIssue({ code: 'custom', path: ['obstacles'], message: 'Obstacle capacity exceeded' })
    if (!data.combustion)
      data.sources?.forEach((s, i) => {
        if (s.fuel !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: ['sources', i, 'fuel'],
            message: 'Fuel requires combustion settings',
          })
      })
    const bytes =
      (data.vorticityConfinement ? 104 : 88) * cells + 16 * (4 + 3 * maxSources + 2 * maxObstacles)
    if (bytes > budgetBytes)
      ctx.addIssue({
        code: 'custom',
        path: ['budgetBytes'],
        message: 'Resident storage requires ' + bytes + ' bytes',
      })
  })
export type FluidDefinition = z.input<typeof fluidSchema>
