import type { EffectDefinition, FieldSource } from '../../src/types.ts'
import { particle } from '../execution/fixture.ts'

export const fields: FieldSource[] = [
  {
    id: 'gust',
    field: 'wind',
    value: [0.5, -0.1, 1],
    position: [0, 0, 0],
    radius: 4,
    velocity: [1, 0.5, 0],
    start: 0.006667,
    end: 0.123456,
  },
  {
    id: 'settle',
    field: 'wind',
    value: [0, 0.8, 0],
    position: [1, 0, 1],
    radius: 3,
    start: 0.123456,
    end: 0.251,
  },
]

export function frames(): EffectDefinition {
  const p = particle()
  p.motion.position = [0.1, 0.2, 0.3]
  p.motion.speed = [0, 0]
  p.lifetime = 0.5
  return {
    id: 'PerFrame',
    layers: { mist: { type: 'emitter', settings: p, simulation: { hz: 10 } } },
    timeline: {
      spread: { kind: 'burst', layer: 'mist', start: 0.006667, every: 0.031, duration: 0.124, count: 17 },
    },
    data: {
      fields: { wind: 'vec3' },
      emitters: {
        mist: {
          attributes: {
            born: { type: 'float', init: { particle: 'time' } },
            now: { type: 'float', init: { particle: 'time' }, update: { particle: 'time' } },
            elapsed: {
              type: 'float',
              init: 0,
              update: { add: [{ attribute: 'elapsed' }, { particle: 'delta' }] },
            },
            age: { type: 'float', init: { particle: 'age' }, update: { particle: 'age' } },
            delta: { type: 'float', init: 0, update: { particle: 'delta' } },
            count: { type: 'uint', init: 0, update: { add: [{ attribute: 'count' }, 1] } },
            oldCount: { type: 'uint', init: 0, update: { attribute: 'count' } },
            initial: { type: 'vec3', init: { field: 'wind' } },
            drift: {
              type: 'vec3',
              init: [0, 0, 0],
              update: { add: [{ attribute: 'drift' }, { mul: [{ field: 'wind' }, { particle: 'delta' }] }] },
            },
            wind: { type: 'vec3', init: [0, 0, 0], update: { field: 'wind' } },
          },
          outputs: { size: { add: [1, { attribute: 'elapsed' }] }, offset: { attribute: 'drift' } },
        },
      },
    },
  }
}
