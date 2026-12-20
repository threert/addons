import type { z } from 'zod'
import type { MaterialBsdf, materialBsdfSchema } from '../src/bsdf.ts'

const medium = {
  color: [1, 1, 1],
  roughness: 0.22,
  metalness: 0,
  transmission: 0.94,
  ior: 1.49,
  dispersion: 0.25,
  attenuationColor: [0.09, 0.57, 0.83],
  thickness: { param: 'depth' },
  attenuationDistance: { param: 'length' },
} as const
const doc: MaterialBsdf = {
  format: 'threert.material-bsdf/1',
  parameters: {
    depth: { type: 'float', unit: 'localUnits', min: 0, max: 2, default: 0.2 },
    length: { type: 'float', unit: 'worldUnits', min: 0, max: 5, default: 1.4 },
  },
  base: medium,
  layers: [
    {
      kind: 'mix',
      id: 'metal',
      coverage: 0.3,
      surface: { color: [0.9, 0.6, 0.4], metalness: 1, roughness: 0.28, anisotropy: 0.8 },
    },
  ],
}
const input: z.input<typeof materialBsdfSchema> = doc
type Layer = MaterialBsdf['layers'][number]
// @ts-expect-error Only the substrate can contain a refracting medium.
const second: Layer = { kind: 'mix', id: 'second', coverage: 1, surface: medium }
const varnish = {
  kind: 'coat',
  id: 'film',
  coverage: 0.7,
  roughness: 0.1,
  ior: 1.51,
  thicknessMm: 0.1,
  absorptionPerMm: [0.2, 0.1, 0.5],
  attenuationDistance: 1,
} as const
// @ts-expect-error A coating uses per-mm absorption and cannot carry volume attenuation distance.
const invalid: Layer = varnish
void [input, second, invalid]
