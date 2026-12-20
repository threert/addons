import { compileEffect, type EffectDefinition } from '../../../src/index.ts'

// A telegraph followed by an arc. No particle system or renderer dependency.
// The host owns the live target binding and decides when to send "fire".
export const arc = {
  id: 'arc',
  params: { width: { type: 'float', unit: 'm', read: 'live', default: 0.08, range: [0.01, 0.4] } },
  bindings: { aim: { type: 'point3', space: 'world', missing: 'drain' } },
  signals: { fire: { point: 'point3' } },
  layers: {
    guide: { type: 'mesh', inputs: { position: { binding: 'aim' } }, settings: { shape: 'reticle' } },
    bolt: { type: 'arc', inputs: { from: [0, 4, 0], to: { event: 'point' }, width: { param: 'width' } } },
    pulse: {
      type: 'light',
      inputs: { position: { event: 'point' } },
      settings: {
        color: [0.1, 0.6, 1],
        intensity: 8,
        radius: 5,
        offset: [0, 0.1, 0],
        envelope: {
          duration: 0.12,
          curve: [
            [0, 1],
            [0.7, 0.6],
            [1, 0.25],
          ],
        },
      },
    },
  },
  timeline: {
    target: { kind: 'window', layer: 'guide', until: 'fire' },
    flash: { kind: 'window', layer: 'bolt', on: 'fire', duration: 0.18 },
    light: { kind: 'window', layer: 'pulse', on: 'fire', duration: 0.12, tail: 0.05 },
  },
} as const satisfies EffectDefinition

export const arcProgram = compileEffect(arc)
