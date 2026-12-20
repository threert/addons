import type { EffectDefinition } from '../../src/types.ts'

export function sword(): EffectDefinition {
  return {
    id: 'TravellingSword',
    params: {
      tint: { type: 'color', space: 'linear-srgb', read: 'live', default: [0.9, 0.7, 0.5] },
      width: { type: 'float', unit: 'm', read: 'live', range: [0, 0.5], default: 0.11 },
    },
    bindings: {
      grip: { type: 'point3', space: 'world', missing: 'drain' },
      tip: { type: 'point3', space: 'world', missing: 'drain' },
    },
    layers: {
      edge: {
        type: 'ribbon',
        inputs: {
          from: { binding: 'grip' },
          to: { binding: 'tip' },
          tint: { param: 'tint' },
          width: { param: 'width' },
        },
      },
    },
    timeline: { sweep: { kind: 'window', layer: 'edge', duration: 0.8, tail: 0.25 } },
  }
}
