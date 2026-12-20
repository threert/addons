import * as T from 'three/webgpu'
import { vec3, vec4 } from 'three/tsl'
import {
  blendStates,
  materialRenderState,
  type EffectDefinition,
  type ParticleOutput,
} from '../../src/index.ts'
import type { MaterialProgram } from '../../src/webgpu/program.ts'
import { particle } from '../execution/fixture.ts'
import { effect, geometry, programs } from '../pool-draws/fixture.ts'
import { spec } from '../spec.ts'

export { geometry, programs }

export function ink(): MaterialProgram {
  const surface = spec('frost', ['gain', 'phase', 'trail'])
  return {
    spec: {
      ...surface,
      requirements: { outputs: ['sprite'], attributes: ['position'], semantics: ['spriteUV', 'tint'] },
      render: materialRenderState({
        coverage: 'alpha',
        depthTest: false,
        depthWrite: false,
        localTime: true,
        blend: blendStates.additive,
      }),
    },
    create(ctx) {
      const m = new T.MeshBasicNodeMaterial()
      m.toneMapped = false
      const power = ctx.inputs.gain as T.Node<'float'>,
        phase = ctx.inputs.phase as T.Node<'float'>,
        trail = ctx.inputs.trail as T.Node<'float'>
      const uv = ctx.uv
      const shade = vec3(uv.x.add(phase), uv.y.add(trail), ctx.time.add(0.25))
      const rgb = ctx.tint.xyz.mul(shade).mul(ctx.tint.w).mul(power)
      m.fragmentNode = vec4(rgb, 1)
      return m
    },
  }
}

export function embers(count = 48, bench = false): EffectDefinition {
  const e = particle()
  e.startColor = { from: [1, 0.74, 0.24, 0.8], to: [0.35, 0.65, 1, 0.95] }
  e.startColorSpace = 'srgb'
  e.lifetime = bench ? 3 : [0.28, 0.91]
  e.startSize = bench ? [0.025, 0.057] : [0.08, 0.19]
  e.motion.position = [0.12, -0.05, 0.04]
  e.motion.shape = { kind: 'box', scale: [1.3, 1, 0.35], angles: [0.2, -0.3, 0.1], offset: [0, 0.12, 0] }
  e.motion.rotation = [0, Math.sin(0.23), 0, Math.cos(0.23)]
  e.motion.speed = [0.15, 1.4]
  e.motion.gravity = [0.23, -1.5, 0.4]
  e.motion.startRotation = [
    [0, 0],
    [0, 0],
    [-0.8, 0.8],
  ]
  e.motion.angularVelocity = [
    [0, 0],
    [0, 0],
    [-2, 2],
  ]
  e.output.bindings = {
    gain: { param: 'power' },
    phase: { particle: 'phase' },
    trail: {
      curve: [
        [0, 0.3],
        [1, 0.9],
      ],
      sample: 'stepStart',
    },
  }
  return {
    id: 'Embers',
    params: { power: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.5, read: 'live' } },
    layers: {
      fire: {
        type: 'emitter',
        settings: e,
        ...(!bench && {
          inputs: {
            gain: {
              linear: [
                [0, 0.3],
                [0.31, 1.15],
                [0.9, 0.85],
              ],
            },
          },
        }),
      },
    },
    timeline: {
      fire: bench
        ? { kind: 'burst', layer: 'fire', count }
        : { kind: 'burst', layer: 'fire', count, start: 0.013456, every: 0.175, duration: 0.58 },
    },
  }
}

export function swirls(): EffectDefinition {
  const source = embers(30)
  const unit = source.layers!.fire
  if (unit.type !== 'emitter') throw Error()
  const profile = unit.settings
  profile.motion.shape = {
    kind: 'circle',
    radius: 0.64,
    thickness: 0.5,
    arc: 5.9,
    scale: [1, 1, 1],
    angles: [0.1, 0.22, -0.2],
    offset: [0, 0, 0],
  }
  profile.motion.sweep = {
    kind: 'stream',
    wobble: 0.18,
    length: 0.4,
    turns: 1.25,
    expand: 0.35,
    cycle: { period: [0.18, 0.51], repeat: true },
  }
  profile.output.atlas = { columns: 2, rows: 3, frame: 'random' }
  profile.motion.gravity = [0.2, -0.45, 0.1]
  return { ...source, id: 'Swirls' }
}

// Reuse the production mesh stream, displacement, hinge, atlas and vec4 fixture.
// Its data attributes and sorting intentionally belong to the fallback path.
export function parts(): EffectDefinition {
  const source = effect(3),
    unit = source.layers!.unit
  if (unit.type !== 'emitter') throw Error()
  delete source.data
  delete source.bindings
  delete unit.inputs
  const profile = unit.settings
  profile.motion.shape = {
    kind: 'sphere',
    radius: 0.23,
    thickness: 0.7,
    scale: [1, 1, 1],
    angles: [0, 0, 0],
    offset: [0, 0, 0],
  }
  const bindings = (o: ParticleOutput) => {
    delete o.sort
    o.bindings = {
      inst: { components: [{ param: 'power' }, 0.2, 0.4, { param: 'power' }] },
      color: { param: 'wash' },
      ...(o.material === 'Ink' && { shift: { param: 'drift' } }),
    }
  }
  bindings(profile.output)
  for (const o of Object.values(profile.outputs!)) bindings(o)
  profile.outputs!.fleck.gain = 0.65
  return source
}
