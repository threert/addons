import type { EffectDefinition } from '@threert/vfx'
import { spark } from './materials.ts'

// Normal emitter settings. The host supplies a world point, without storing Three objects here.
export const flare = {
  id: 'OrbitFlare',
  bindings: { tip: { type: 'point3', space: 'world', missing: 'drain' } },
  signals: { flare: {} },
  layers: {
    sparks: {
      type: 'emitter',
      inputs: { position: { binding: 'tip' } },
      settings: {
        // A local burst keeps travelling with the vane after the signal.
        space: 'local',
        lifetime: 0.46,
        startSize: [0.05, 0.095],
        startColor: [1, 1, 1, 1],
        motion: {
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          shape: { kind: 'box', offset: [0, 0, 0], angles: [0, 0, 0], scale: [0.17, 0.17, 0.02] },
          speed: [0, 0],
          gravity: [0, 0, 0],
          startRotation: [
            [0, 0],
            [0, 0],
            [0, 0],
          ],
          angularVelocity: [
            [0, 0],
            [0, 0],
            [0, 0],
          ],
        },
        output: {
          shape: { kind: 'sprite' },
          material: spark.spec.id,
          size: [
            [0, 0.5],
            [0.1, 1],
            [0.65, 0.86],
            [1, 0],
          ],
        },
      },
    },
  },
  timeline: { pulse: { kind: 'burst', layer: 'sparks', count: 13, on: 'flare' } },
} satisfies EffectDefinition
