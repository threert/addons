import type { EffectDefinition } from '../../src/types.ts'
import { particle } from '../execution/fixture.ts'

export function radial(): EffectDefinition {
  const shell = {
    radius: 0.4,
    thickness: 0.7,
    angles: [0.24, -0.4, 0.7],
    offset: [0, 0.3, 0.1],
    scale: [1.1, 0.9, 1.5],
  } as const
  const sphere = particle(),
    circle = particle(),
    cone = particle()
  sphere.motion.shape = { kind: 'sphere', ...shell }
  circle.motion.shape = { kind: 'circle', ...shell, arc: 5 }
  cone.motion.shape = { kind: 'cone', ...shell, arc: 4, angle: 0.4 }
  for (const profile of [sphere, circle, cone]) {
    profile.motion.rotation = [Math.sin(0.2), 0, 0, Math.cos(0.2)]
    profile.motion.position = [-0.1, 0.2, 0.3]
    profile.motion.speed = [0.5, 3]
    profile.motion.gravity = [0.1, -0.22, 0.1]
  }
  return {
    id: 'Radial',
    layers: {
      sphere: { type: 'emitter', settings: sphere, simulation: { hz: 120 } },
      circle: { type: 'emitter', settings: circle, simulation: { hz: 120 } },
      cone: { type: 'emitter', settings: cone, simulation: { hz: 120 }, inputs: { direction: [0, 1, 0] } },
    },
    timeline: {
      shell: { kind: 'burst', layer: 'sphere', count: 8 },
      ring: { kind: 'burst', layer: 'circle', count: 7 },
      rays: { kind: 'burst', layer: 'cone', count: 6 },
    },
  }
}

export function chain(sourceHz = 120, targetHz = 120, id = 'Chain'): EffectDefinition {
  const rocket = particle(),
    flash = particle(),
    embers = particle()
  rocket.lifetime = 0.1
  rocket.motion.speed = [2, 2]
  flash.lifetime = 0.25
  flash.motion.speed = [0.25, 0.25]
  embers.lifetime = 0.3
  embers.motion.speed = [0.5, 0.5]
  const inputs = { position: { event: 'point' }, direction: { event: 'normal' } } as const
  return {
    id,
    finish: 'idle',
    signals: {
      born: { point: 'point3', normal: 'direction3' },
      expired: { point: 'point3', normal: 'direction3' },
    },
    layers: {
      rocket: {
        type: 'emitter',
        settings: rocket,
        simulation: { hz: sourceHz, onBirth: 'born', onDeath: 'expired' },
      },
      flash: { type: 'emitter', settings: flash, inputs, simulation: { hz: 120 } },
      embers: { type: 'emitter', settings: embers, inputs, simulation: { hz: targetHz } },
    },
    timeline: {
      launch: { kind: 'burst', layer: 'rocket', count: 2 },
      ignition: { kind: 'burst', layer: 'flash', on: 'born', count: 2 },
      spray: { kind: 'burst', layer: 'embers', on: 'expired', count: 3 },
    },
  }
}

export function showers(): EffectDefinition {
  const spray = particle(),
    core = particle()
  spray.lifetime = [0.61, 0.93]
  spray.startSize = { x: [0.12, 0.21], y: [0.13, 0.18], z: 0.2 }
  spray.startColorSpace = 'srgb'
  spray.startColor = { from: [0.2, 0.4, 0.8, 0.7], to: [0.8, 0.6, 0.2, 0.4] }
  spray.output.bindings = {
    gain: { attribute: 'elapsed' },
    power: { param: 'power' },
    bias: { param: 'bias' },
  }
  spray.output.atlas = { columns: 3, rows: 2, frame: 'random' }
  spray.motion.shape = {
    kind: 'box',
    angles: [0.1, -0.3, 0.5],
    offset: [0.2, 0.1, 0],
    scale: [1.2, 0.65, 0.3],
  }
  spray.motion.position = [0.1, 0.05, -0.1]
  spray.motion.gravity = [0, -0.4, 0]
  spray.motion.speed = [0.25, 0.75]
  spray.motion.startRotation = [
    [0, 0],
    [0, 0],
    [-0.65, 0.65],
  ]
  spray.motion.angularVelocity = [
    [0, 0],
    [0, 0],
    [-1, 1],
  ]
  core.startSize = 0.48
  core.output.bindings = { power: { param: 'power' }, bias: { param: 'bias' } }
  core.startColor = [0.2, 0.5, 0.8, 0.8]
  return {
    id: 'Shower',
    params: {
      power: { type: 'float', unit: 'ratio', range: [0, 1], default: 1, read: 'live' },
      bias: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.9, read: 'once' },
      color: { type: 'color', space: 'linear-srgb', default: [1, 0.75, 0.5], read: 'live' },
    },
    signals: { pulse: { point: 'point3' } },
    data: {
      fields: { wind: 'vec3' },
      emitters: {
        spray: {
          updateMode: 'fixed',
          attributes: {
            elapsed: {
              type: 'float',
              init: 0.25,
              update: { add: [{ attribute: 'elapsed' }, { particle: 'delta' }] },
            },
          },
          outputs: { gain: { attribute: 'elapsed' }, size: 1.1 },
        },
      },
    },
    layers: {
      spray: {
        type: 'emitter',
        settings: spray,
        inputs: { tint: { param: 'color' }, gain: { param: 'power' } },
        simulation: {
          hz: 120,
          behaviors: [
            { kind: 'field', field: 'wind' },
            { kind: 'drag', rate: 0.45 },
          ],
        },
      },
      core: { type: 'emitter', settings: core, inputs: { position: { event: 'point' } } },
    },
    timeline: {
      stream: { kind: 'burst', layer: 'spray', count: 7, every: 0.1, duration: 0.4 },
      flash: { kind: 'burst', layer: 'core', count: 1, on: 'pulse' },
    },
  }
}
