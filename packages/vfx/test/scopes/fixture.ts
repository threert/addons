import type { EffectDefinition, ParameterLayout } from '../../src/index.ts'
import { definition } from '../bindings/fixture.ts'

export const environment = {
  heat: { type: 'float', unit: 'ratio', default: 0.5, range: [0, 1] },
  sky: { type: 'color', space: 'linear-srgb', default: [0.5, 0.6, 0.75] },
  wind: { type: 'vec3', unit: 'ratio', default: [0, -0.75, 0.5], range: [-1, 1] },
} as const satisfies ParameterLayout

export function spark(id = 'Spark'): EffectDefinition {
  const fx = definition(3, {
    material: 'Ember',
    shape: { kind: 'sprite' },
    bindings: {
      gain: { param: 'heat' },
      tint: { param: 'sky' },
      flowDirection: { param: 'wind' },
      rimPower: { param: 'edge' },
    },
  })
  fx.id = id
  fx.params = {
    heat: { ...environment.heat, global: 'heat', read: 'live' },
    sky: { ...environment.sky, global: 'sky', read: 'live' },
    wind: { ...environment.wind, global: 'wind', read: 'live' },
    edge: { type: 'float', read: 'live', unit: 'exponent', range: [1, 5], default: 2 },
  }
  return fx
}
export const source = { type: 'EnergyMaterial@1', inputs: {} } as const
