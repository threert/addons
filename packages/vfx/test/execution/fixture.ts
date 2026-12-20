import type { EmitterProfile, EffectDefinition } from '../../src/types.ts'

export function particle(variant = 0): EmitterProfile {
  return {
    lifetime: 2,
    startSize: 0.25,
    startColor: [1, 1, 1, 1],
    space: 'world',
    motion: {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      shape: { kind: 'point' },
      speed: [0, 0],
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
      gravity: [0, 0, 0],
    },
    output: {
      shape: { kind: 'sprite' },
      material: 'frost',
      opacity: [
        [0.07, 0.1],
        [0.35, 0.92],
        [0.77, variant ? 0.1 : 0.4],
        [0.95, 0.7],
      ],
      size: {
        x: [
          [0, 0.2],
          [0.55, 1.4],
          [1, 0.8],
        ],
        y: [
          [0, 1.5],
          [0.8, 0.2],
        ],
        z: [
          [0.3, 0.55, 1, 2],
          [0.81, 1.6, -2, -0.8],
        ],
      },
    },
  }
}

export function flakes(): EffectDefinition {
  const snow = particle(),
    tile = particle(1)
  for (const p of [snow, tile]) {
    p.lifetime = [1.3, 2]
    p.startSize = [0.18, 0.4]
    p.motion.shape = { kind: 'box', scale: [1.4, 1.5, 0.1], offset: [0, 0, 0], angles: [0, 0, 0] }
  }
  // The growing sprite batch crosses the dispatch threshold on its third launch.
  snow.output.size = Array.from({ length: 8 }, (_, i) => [i / 7, 0.3 + 0.12 * i])
  snow.output.bindings = {
    gain: { add: [0.5, { mul: [0.75, { field: 'heat' }] }] },
    uvOffsetU: {
      curve: [
        [0.04, -0.8, 1, 3],
        [0.51, 0.45, -1, -0.6],
        [0.93, -0.4, -0.45, 2],
      ],
      sample: 'stepStart',
    },
    dissolve: { particle: 'phase' },
  }
  tile.output.bindings = {
    gain: {
      curve: [
        [0, 0.1],
        [0.45, 0.77],
        [1, 0.8],
      ],
    },
    uvOffsetV: 0.125,
  }
  tile.output.shape = { kind: 'mesh', mesh: 'tile' }
  return {
    id: 'Flakes',
    data: {
      fields: { heat: 'float' },
      emitters: {
        snow: {
          attributes: {
            brightness: {
              type: 'float',
              init: 0.65,
              update: { add: [0.6, { mul: [0.2, { particle: 'age' }] }] },
            },
          },
          outputs: { gain: { attribute: 'brightness' } },
        },
      },
    },
    layers: { snow: { type: 'emitter', settings: snow }, tile: { type: 'emitter', settings: tile } },
    timeline: {
      crystals: { kind: 'burst', layer: 'snow', count: 30, every: 0.2, duration: 0.6 },
      stones: { kind: 'burst', layer: 'tile', count: 12 },
    },
  }
}
