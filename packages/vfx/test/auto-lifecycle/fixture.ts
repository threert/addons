import {
  blendStates,
  materialRenderState,
  type EffectDefinition,
  type EmitterProfile,
  type ParameterLayout,
} from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'

export const layout = {
  heat: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.8 },
} as const satisfies ParameterLayout
export const surface = {
  ...spec('Sparks', ['heat', 'phase']),
  requirements: {
    outputs: ['sprite', 'stretched'],
    attributes: ['position'],
    semantics: ['spriteUV', 'tint'],
  },
  render: materialRenderState({
    coverage: 'alpha',
    depthTest: false,
    depthWrite: false,
    blend: blendStates.additive,
  }),
} as const
const heat = { ...layout.heat, global: 'heat', read: 'live' } as const

function spark(life: number, color: EmitterProfile['startColor'], y: number) {
  const p = particle()
  p.lifetime = life
  p.startSize = [0.074, 0.121]
  p.startColor = color
  p.motion.position = [0, y, 0]
  p.motion.shape = { kind: 'box', scale: [0.61, 0.27, 0.04], angles: [0, 0, 0.12], offset: [0, 0, 0] }
  p.motion.gravity = [0.09, -0.68, 0]
  p.motion.speed = [0.08, 0.37]
  p.motion.startRotation = [
    [0, 0],
    [0, 0],
    [-0.4, 0.4],
  ]
  p.motion.angularVelocity = [
    [0, 0],
    [0, 0],
    [-1.1, 0.9],
  ]
  p.output = {
    shape: { kind: 'sprite' },
    material: 'Sparks',
    bindings: { heat: { param: 'heat' }, phase: { particle: 'phase' } },
  }
  return p
}

export function echo(): EffectDefinition {
  return {
    id: 'Echo',
    finish: 'idle',
    params: { heat },
    layers: { embers: { type: 'emitter', settings: spark(0.16, [0.02, 0.055, 0.98, 0.8], 0) } },
    timeline: { echo: { kind: 'burst', layer: 'embers', count: 4, every: 0.075, duration: 0.24 } },
  }
}

export function chime(): EffectDefinition {
  const free = spark(0.2, [1, 0.03, 0.01, 0.83], 0.02)
  free.outputs = { halo: { ...free.output, offset: [0, 0.21, 0], scale: 0.6, gain: 0.72 } }
  return {
    id: 'Chime',
    finish: 'idle',
    params: { heat, power: { type: 'float', unit: 'ratio', range: [0, 1], read: 'live', default: 1 } },
    layers: {
      free: { type: 'emitter', settings: free, inputs: { gain: { param: 'power' } } },
      drag: {
        type: 'emitter',
        settings: spark(0.275, [0.025, 1, 0.06, 0.78], -0.47),
        simulation: { hz: 120, behaviors: [{ kind: 'drag', rate: 0.72 }] },
      },
      mark: {
        type: 'mesh',
        settings: { shape: 'orb', offset: [0, 0.47, 0] },
        inputs: { scale: 0.14, tint: [0.3, 0.2, 0.05] },
      },
      lamp: {
        type: 'light',
        settings: { color: [1, 0.25, 0.08], intensity: 1, radius: 0.75 },
        inputs: { gain: { param: 'heat' } },
      },
    },
    timeline: {
      loop: { kind: 'burst', layer: 'free', count: 11, start: 0.011337, every: 0.08 },
      accent: { kind: 'burst', layer: 'free', count: 5, start: 0.052345 },
      streak: { kind: 'burst', layer: 'drag', count: 7, start: 0.003937, every: 0.125 },
      mark: { kind: 'window', layer: 'mark', tail: 0.03 },
      lamp: { kind: 'window', layer: 'lamp', tail: 0.04 },
    },
    parts: { afterglow: { effect: 'Echo', origin: [0, 0.73, 0], start: 0.037123, maxTail: 0.21 } },
  }
}
export const documents = () => [chime(), echo()]
export const left = { seed: 0xfa32bc10, origin: [-0.89, 0, 0], priority: 3 } as const
export const right = {
  seed: 0x1cf385f6,
  origin: [0.91, 0, 0],
  priority: 1,
  scale: 0.87,
  quaternion: [0, 0, Math.sin(0.1), Math.cos(0.1)],
} as const
