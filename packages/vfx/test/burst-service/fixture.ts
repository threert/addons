import type { BurstHit, BurstServiceProfile } from '../../src/burst-service/index.ts'
import type { EffectDefinition } from '../../src/types.ts'
import { particle } from '../execution/fixture.ts'

export function impact(id = 'Hit'): EffectDefinition {
  const spark = particle(),
    flash = particle()
  for (const p of [spark, flash]) {
    p.output = { shape: { kind: 'sprite' }, material: 'frost' }
    p.lifetime = 0.25
    p.startSize = 0.062
    p.motion.gravity = [0, -0.27, 0]
  }
  spark.motion.speed = [0.08, 0.26]
  spark.motion.shape = { kind: 'box', scale: [0.14, 0.11, 0.01], angles: [0, 0, 0], offset: [0, 0, 0] }
  spark.startSize = [0.035, 0.069]
  flash.startSize = 0.08
  flash.motion.position = [0, 0.11, 0]
  flash.lifetime = 0.125
  const inputs = {
    position: { event: 'point' },
    direction: { event: 'normal' },
    tint: { event: 'tint' },
    gain: { event: 'gain' },
  } as const
  return {
    id,
    finish: 'manual',
    signals: { hit: { point: 'point3', normal: 'direction3', tint: 'color', gain: 'ratio' } },
    layers: {
      spark: { type: 'emitter', settings: spark, inputs },
      flash: { type: 'emitter', settings: flash, inputs },
    },
    timeline: {
      debris: { kind: 'burst', on: 'hit', layer: 'spark', count: 4 },
      after: { kind: 'burst', on: 'hit', layer: 'flash', count: 1, start: 0.025 },
    },
  }
}

export function profile(changes: Partial<BurstServiceProfile> = {}): BurstServiceProfile {
  return {
    cellSize: 2,
    maxCells: 4,
    maxPending: 64,
    idleSeconds: 0.05,
    eventHistory: 16,
    effects: { Hit: { signal: 'hit', seed: 49, maxActivations: 8 } },
    ...changes,
  }
}

export function hit(id: string, x: number, y = 0.2, time?: number, importance = 0): BurstHit {
  return {
    id,
    importance,
    time,
    data: { point: [x, y, 0], normal: [0, 1, 0], tint: [0.8, 0.32, 1], gain: 0.85 },
  }
}
