import type { EffectDefinition, EmitterProfile } from '../../src/types.ts'
import type { Motion } from '../../src/motion.ts'
import { particle } from '../execution/fixture.ts'

export function forces(): EffectDefinition {
  const velocity: Motion['velocity'] = {
    linear: [0.2, -0.31, 0.3],
    orbital: [1.2, 0.3, -0.75],
    center: [0.3, 0, 0.1],
    radial: 0.33,
    multiplier: 1.2,
  }
  const noise = { strength: 0.46, frequency: 2.2, scroll: -1.1, damping: true }
  const limit = { speed: 1.4, dampen: 0.73, drag: 0.43, bySize: true, bySpeed: true }
  function profile(parts: Partial<Motion>): EmitterProfile {
    const p = particle()
    p.lifetime = [0.82, 1.18]
    p.startSize = { x: [0.22, 0.84], y: 0.2, z: 0.4 }
    p.motion = {
      ...p.motion,
      position: [0.16, -0.08, 0.22],
      rotation: [Math.sin(0.17), 0, 0, Math.cos(0.17)],
      speed: [0.1, 2.4],
      gravity: [0.4, -1.1, 0.15],
      shape: {
        kind: 'sphere',
        radius: 0.57,
        thickness: 0.7,
        angles: [0.1, 0.15, -0.2],
        offset: [-0.25, 0.16, -0.35],
        scale: [0.9, 1.2, 1.4],
      },
      ...parts,
    }
    return p
  }
  const behavior = {
    hz: 120,
    behaviors: [
      { kind: 'force', value: [0, -0.3, 0.15] },
      { kind: 'drag', rate: 0.35 },
    ],
  } as const
  const emitter = (parts: Partial<Motion>, hz = 120) => ({
    type: 'emitter' as const,
    settings: profile(parts),
    simulation: { hz },
  })
  const bounce = particle()
  bounce.motion.position = [0, 1, 0]
  bounce.motion.velocity = {
    linear: [0.25, -1.5, 0.64],
    orbital: [0.25, 0, 0.07],
    center: [0, 0, 0],
    radial: 0,
    multiplier: 1,
  }
  bounce.motion.gravity = [0, -2, 0]
  return {
    id: 'Motion',
    surfaces: { floor: { kind: 'plane', normal: [0, 1, 0] } },
    data: {
      emitters: {
        held: {
          updateMode: 'fixed',
          attributes: { steps: { type: 'float', init: 0, update: { add: [{ attribute: 'steps' }, 1] } } },
        },
      },
    },
    layers: {
      orbit: emitter({ velocity }, 60),
      lattice: emitter({ noise: { ...noise, damping: false } }),
      drag: emitter({ limit }),
      stopped: emitter({ limit: { ...limit, speed: 0, dampen: 1, drag: 0 } }),
      field: { type: 'emitter', settings: profile({ velocity, limit, noise }), simulation: behavior },
      still: emitter({ noise: { ...noise, frequency: 0 } }),
      held: emitter({
        sweep: { kind: 'burst', wobble: 0.4, drag: 0.1, cycle: { period: [0.25, 0.25], repeat: false } },
      }),
      varied: emitter({ sweep: { kind: 'stream', wobble: 0.33, expand: 0.3, turns: -0.7, length: 3 } }),
      rebound: {
        type: 'emitter',
        settings: bounce,
        simulation: { hz: 120, contact: { surface: 'floor', response: 'bounce', restitution: 0.7 } },
      },
    },
    timeline: {
      a: { kind: 'burst', layer: 'orbit', count: 127, start: 0.0117 },
      b: { kind: 'burst', layer: 'lattice', count: 129, start: 0.008334 },
      c: { kind: 'burst', layer: 'drag', count: 67, start: 0.008332 },
      d: { kind: 'burst', layer: 'stopped', count: 7 },
      e: { kind: 'burst', layer: 'field', count: 97, every: 0.15, duration: 0.6 },
      f: { kind: 'burst', layer: 'still', count: 31 },
      g: { kind: 'burst', layer: 'held', count: 39 },
      h: { kind: 'burst', layer: 'varied', count: 80, start: 0.016666 },
      i: { kind: 'burst', layer: 'rebound', count: 3 },
    },
  }
}
