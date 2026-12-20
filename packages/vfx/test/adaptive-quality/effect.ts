import type { EffectDefinition, Layer } from '../../src/types.ts'
import type { AdaptiveEffect } from '../../src/quality/adaptive.ts'
import { particle } from '../execution/fixture.ts'

function emitter(
  size: number,
  y: number,
  color: [number, number, number, number],
  spread: number,
): Extract<Layer, { type: 'emitter' }> {
  const p = particle()
  // Intentionally mark the protected layer as detail so priority changes
  // are visible even in the presence of equally large primary requests.
  p.importance = size > 0.2 ? 'detail' : 'primary'
  p.startSize = size
  p.startColor = color
  p.output = { shape: { kind: 'sprite' }, material: 'frost' }
  p.motion.position = [0, y, 0]
  p.motion.shape = { kind: 'box', angles: [0, 0, 0], scale: [spread, spread / 2, 0.02], offset: [0, 0, 0] }
  p.motion.speed = [0.01, 0.14]
  return { type: 'emitter', settings: p }
}

export function spell(full: boolean): EffectDefinition {
  return {
    id: 'Spell',
    signals: { pulse: { point: 'point3' } },
    layers: {
      hero: emitter(0.26, 0, [1, 0.32, 0.01, 1], 0.3),
      aura: emitter(0.09, 0.28, [0.04, 0.28, 0.96, 1], 0.46),
      pulse: { ...emitter(0.14, 0, [0.03, 1, 0.06, 1], 0.42), inputs: { position: { event: 'point' } } },
      ...(full && { dust: emitter(0.063, -0.46, [0.77, 0.17, 0.91, 1], 0.91) }),
    },
    timeline: {
      core: { kind: 'burst', layer: 'hero', count: 3 },
      glow: { kind: 'burst', layer: 'aura', count: full ? 12 : 2 },
      flashes: { kind: 'burst', layer: 'pulse', count: 5, on: 'pulse' },
      ...(full && { spray: { kind: 'burst' as const, layer: 'dust', count: 48 } }),
    },
  }
}

export const spells: AdaptiveEffect = {
  tiers: [
    { world: 'full', effect: 'Spell' },
    { world: 'low', effect: 'Spell' },
  ],
  protectedLayers: ['hero'],
  detailLayers: ['pulse'],
}

export const combined: EffectDefinition = {
  id: 'Combined',
  layers: {
    hero: emitter(0.24, 0, [1, 0.3, 0.1, 1], 0.2),
    edge: { type: 'ribbon', inputs: { from: [-0.6, -0.3, 0], to: [0.4, 0.2, 0], width: 0.1 } },
    arc: { type: 'arc', inputs: { from: [-0.6, 0.5, 0], to: [0.4, 0.4, 0], width: 0.04 } },
    orb: { type: 'mesh', inputs: { position: [0.6, -0.4, 0], scale: 0.16 } },
    glow: { type: 'light', settings: { color: [1, 0.3, 0.15], intensity: 1, radius: 1 } },
  },
  timeline: {
    flash: { kind: 'burst', layer: 'hero', count: 3 },
    ribbon: { kind: 'window', layer: 'edge', duration: 1 },
    wire: { kind: 'window', layer: 'arc', duration: 1 },
    bead: { kind: 'window', layer: 'orb', duration: 1 },
    lamp: { kind: 'window', layer: 'glow', duration: 1 },
  },
}
