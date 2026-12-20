import { particle } from '../execution/fixture.ts'
import type { EffectDefinition } from '../../src/types.ts'

export function hierarchy(): EffectDefinition[] {
  const local = particle(),
    fixed = particle()
  local.space = 'local'
  return [
    {
      id: 'Leaf',
      layers: { moving: { type: 'emitter', settings: local }, still: { type: 'emitter', settings: fixed } },
      timeline: {
        moving: { kind: 'burst', layer: 'moving', count: 2 },
        still: { kind: 'burst', layer: 'still', count: 2 },
      },
    },
    { id: 'Middle', parts: { shared: { effect: 'Leaf' } } },
    {
      id: 'Parent',
      bindings: { hand: { type: 'point3', space: 'world', missing: 'freeze' } },
      parts: {
        attached: { effect: 'Middle', origin: { binding: 'hand' } },
        pinned: { effect: 'Middle', origin: [1, 0, 0] },
      },
    },
  ]
}

export function sockets(): EffectDefinition {
  const local = particle()
  local.space = 'local'
  local.lifetime = [0.28, 0.74]
  local.startSize = { x: 0.1, y: 0.13, z: 0.04 }
  local.motion.position = [-0.15, 0.1, 0.21]
  local.motion.rotation = [-0.2, 0.12, 0.08, Math.sqrt(1 - 0.2 ** 2 - 0.12 ** 2 - 0.08 ** 2)]
  local.motion.speed = [0.3, 1.9]
  local.motion.gravity = [-0.1, 0.35, 0.32]
  local.motion.shape = {
    kind: 'box',
    offset: [0.05, -0.08, 0.01],
    angles: [0.1, 0.4, 0.19],
    scale: [0.43, 0.29, 0.33],
  }
  local.output.sort = { by: 'depth' }
  local.output.offset = [0.05, 0.1, 0]
  const world = structuredClone(local)
  world.space = 'world'
  const hand = { position: { binding: 'hand' } } as const
  const directed = { ...hand, direction: { event: 'normal' } } as const
  const point = { type: 'point3', space: 'world', missing: 'freeze' } as const
  return {
    id: 'Sockets',
    bindings: { hand: point, goal: point },
    signals: { kick: { normal: 'direction3' } },
    paths: {
      bridge: { kind: 'line', from: { binding: 'hand' }, to: { binding: 'goal' } },
      arc: {
        kind: 'bezier',
        arcLength: true,
        from: { binding: 'hand' },
        to: { binding: 'goal' },
        controls: [
          [-0.15, 0.45, 0.28],
          [0.55, 0.23, 0.76],
        ],
      },
    },
    layers: {
      local: { type: 'emitter', settings: local, inputs: hand, simulation: { hz: 120 } },
      fixed: { type: 'emitter', settings: world, inputs: hand, simulation: { hz: 120 } },
      directed: { type: 'emitter', settings: local, inputs: directed, simulation: { hz: 120 } },
      backtrack: {
        type: 'emitter',
        settings: local,
        inputs: directed,
        simulation: {
          hz: 120,
          path: { id: 'arc', from: 0.79, to: 0.22, offset: [-0.02, 0.03, 0.05], stretchX: 0.75 },
        },
      },
      mid: {
        type: 'emitter',
        settings: local,
        inputs: { position: { path: 'bridge', at: 0.37, offset: [0, 0.1, 0.02] } },
        simulation: { hz: 120, behaviors: [{ kind: 'drag', rate: 0.22 }] },
      },
    },
    timeline: {
      first: { kind: 'burst', layer: 'local', count: 48, every: 0.1, duration: 0.21 },
      second: { kind: 'burst', layer: 'fixed', count: 48, every: 0.1, duration: 0.21 },
      halfway: { kind: 'burst', layer: 'mid', count: 15 },
      aim: { kind: 'burst', layer: 'directed', count: 8, on: 'kick' },
      reverse: { kind: 'burst', layer: 'backtrack', count: 8, on: 'kick' },
    },
  }
}
