import * as T from 'three/webgpu'
import { varying, vec3, vec4 } from 'three/tsl'
import { materialRenderState, type EffectDefinition, type ParticleOutput } from '../../src/index.ts'
import type { MaterialProgram } from '../../src/webgpu/program.ts'
import { geometry, inst, streams } from '../streams/fixture.ts'
import { particle } from '../execution/fixture.ts'

export { geometry }

export const drift = {
  type: 'vec3',
  unit: 'm',
  range: [-2, 2],
  default: [-0.25, 0.375, 0.125],
  read: 'live',
} as const

export function programs(painter = false): MaterialProgram[] {
  const color = {
    type: 'color',
    default: [1, 1, 1],
    unit: 'linear-srgb',
    mode: 'absolute',
    animatable: true,
    stage: 'fragment',
  } as const
  const shift = {
    type: 'vec3',
    default: [0, 0, 0],
    unit: 'm',
    min: -2,
    max: 2,
    mode: 'absolute',
    animatable: true,
    stage: 'both',
  } as const
  const common = {
    parameters: { inst, color },
    ports: ['inst', 'color'],
    family: 'Joint',
    variant: 'draw',
    render: materialRenderState({
      side: 'double',
      displacement: 2,
      ...(painter && { depthTest: false, depthWrite: false }),
    }),
  }
  return [
    {
      spec: {
        ...common,
        id: 'Panel',
        requirements: {
          outputs: ['mesh'],
          semantics: ['meshUV', 'tint', 'worldNormal'],
          attributes: ['position', 'uv', 'normal'],
          streams: streams.filter(s => !['uv1', 'tangent'].includes(s.attribute)),
        },
      },
      vertex(ctx) {
        const raw = ctx.streams!.position as T.Node<'vec3'>
        const weight = ctx.streams!.uv2 as T.Node<'vec4'>
        const shift = (ctx.inputs.inst as T.Node<'vec4'>).x.mul(weight.z)
        const axis = ctx.meshDirection!(vec3(1, 0, 0))
        ctx.varyings!.axis = varying(axis)
        return ctx.meshPoint!(raw.add(vec3(shift, 0, 0)))
      },
      create(ctx) {
        const raw = ctx.streams!.uv as T.Node<'vec4'>,
          rgba = ctx.streams!.color as T.Node<'vec4'>
        const mask = ctx.streams!['weight-mask'] as T.Node<'float'>
        const value = ctx.inputs.inst as T.Node<'vec4'>,
          color = ctx.inputs.color as T.Node<'vec3'>
        const axis = ctx.varyings!.axis as T.Node<'vec3'>
        const m = new T.MeshBasicNodeMaterial()
        m.toneMapped = false
        const v = vec3(raw.x.add(ctx.uv.x).add(rgba.r), raw.w.add(mask), ctx.normal.z.abs().add(axis.x.abs()))
        m.fragmentNode = vec4(v.add(color).add(ctx.tint.xyz).add(value.xyz).mul(0.18), 1)
        return m
      },
    },
    {
      spec: {
        ...common,
        id: 'Ink',
        parameters: { inst, color, shift },
        ports: ['inst', 'color', 'shift'],
        requirements: {
          outputs: ['sprite', 'stretched'],
          semantics: ['tint', 'worldNormal'],
          attributes: ['position'],
        },
      },
      vertex(ctx) {
        const move = ctx.inputs.shift as T.Node<'vec3'>
        return ctx.position
          .add(vec3((ctx.inputs.inst as T.Node<'vec4'>).w.mul(0.07), 0, 0))
          .add(move.mul(0.12))
      },
      create(ctx) {
        const m = new T.MeshBasicNodeMaterial()
        m.toneMapped = false
        const pack = ctx.inputs.inst as T.Node<'vec4'>,
          color = ctx.inputs.color as T.Node<'vec3'>
        const base = vec3(ctx.uv.x, ctx.uv.y, ctx.normal.z.abs()).add(ctx.tint.xyz.mul(ctx.tint.w))
        m.fragmentNode = vec4(
          base
            .add(pack.xyz)
            .add(color)
            .add(ctx.inputs.shift as T.Node<'vec3'>)
            .mul(0.24),
          1,
        )
        return m
      },
    },
  ]
}

export function effect(count = 1): EffectDefinition {
  const profile = particle()
  profile.lifetime = 1
  profile.startSize = { x: [0.39, 0.46], y: 0.48, z: 0.38 }
  profile.motion.speed = [1.4, 1.4]
  profile.motion.rotation = [0, Math.sin(0.29), 0, Math.cos(0.29)]
  profile.motion.startRotation = [
    [-0.1, 0.1],
    [0.12, 0.2],
    [-0.1, 0.1],
  ]
  profile.motion.angularVelocity = [
    [0.05, 0.2],
    [0.1, 0.18],
    [-0.42, 0.42],
  ]
  const main: ParticleOutput = {
    shape: { kind: 'mesh', mesh: 'panel' },
    material: 'Panel',
    offset: [-1, 0.45, 0.1],
    pivot: [-0.85, 0.4, 0],
    rotation: [0.18, -0.3, 0.2],
    hinge: {
      axis: [0.2, 0, 1],
      angle: [
        [0, -0.4, 0, 0.5],
        [1, 0.75, 0.3, 0],
      ],
    },
    scale: [1.65, 0.9, 0.7],
    tint: [0.4, 0.85, 0.6],
    atlas: { columns: 3, rows: 2, frame: 'random' },
    sort: { by: 'depth' },
    gain: [
      [0, 0.4],
      [0.75, 0.9],
      [1, 1],
    ],
    size: {
      x: [
        [0, 0.9],
        [1, 1.5],
      ],
      y: [[0, 1.3]],
      z: [[0, 1]],
    },
    bindings: {
      inst: {
        components: [{ param: 'power' }, { particle: 'age' }, { attribute: 'seed' }, { particle: 'gain' }],
      },
      color: { param: 'wash' },
    },
  }
  const fleck: ParticleOutput = {
    shape: { kind: 'sprite' },
    material: 'Ink',
    offset: [0.4, 0.35, 0],
    rotation: [0, 0, 0.43],
    pivot: [0.35, 0.4, 0.1],
    atlas: { columns: 4, rows: 2, frame: 'random' },
    opacity: [
      [0, 0.25],
      [1, 1],
    ],
    gain: { attribute: 'seed', base: 0.4, scale: 0.5 },
    sort: { by: 'distance' },
    bindings: {
      inst: { components: [{ param: 'power' }, { attribute: 'seed' }, 0.7, { particle: 'age' }] },
      color: { particle: 'tint' },
      shift: [0.1, -0.1, 0.2],
    },
  }
  const streak: ParticleOutput = {
    shape: { kind: 'stretched', length: 1.4, speed: 0.2 },
    material: 'Ink',
    offset: [1.15, -0.55, 0.25],
    rotation: [0.25, -0.2, -0.45],
    scale: 0.85,
    hinge: {
      axis: [0.2, 0.5, 0.1],
      angle: [
        [0, 0.1],
        [1, -0.3],
      ],
    },
    bindings: { inst: main.bindings!.inst, color: { param: 'wash' }, shift: { param: 'drift' } },
  }
  const { pivot, hinge, sort, ...base } = main
  const echo: ParticleOutput = {
    ...base,
    offset: [-0.8, -0.6, 0.12],
    rotation: [0.3, 0.1, 0.25],
    atlas: { columns: 2, rows: 1, frame: 1 },
    bindings: {
      inst: { components: [{ param: 'power' }, 0.2, 0.4, { param: 'power' }] },
      color: { param: 'wash' },
    },
  }
  profile.output = main
  profile.outputs = { fleck, streak, echo }
  return {
    id: 'Joint',
    params: {
      drift,
      power: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.25, read: 'live' },
      wash: { type: 'color', space: 'linear-srgb', default: [1, 0.7, 0.35], read: 'live' },
    },
    bindings: { socket: { type: 'point3', space: 'world', missing: 'freeze' } },
    data: {
      emitters: {
        unit: {
          attributes: {
            seed: { type: 'float', init: { add: [0.375, { mul: [0.125, { particle: 'index' }] }] } },
          },
          outputs: { size: 0.9, offset: [0.05, -0.08, 0.02] },
        },
      },
    },
    layers: {
      unit: {
        type: 'emitter',
        settings: profile,
        simulation: { hz: 120 },
        inputs: { position: { binding: 'socket' } },
      },
    },
    timeline: { launch: { kind: 'burst', layer: 'unit', count } },
  }
}

export function spriteOnly() {
  const source = effect()
  const layer = source.layers!.unit
  if (layer.type !== 'emitter') throw Error('Expected an emitter')
  const profile = layer.settings
  const { offset, pivot, rotation, ...simple } = profile.outputs!.fleck
  profile.output = simple
  delete profile.outputs
  return source
}

/** With depth tests disabled, only the order of writes determines the
 * visible particle across the broad overlapping part of each shape. */
export function stacked() {
  const source = effect(4)
  const layer = source.layers!.unit
  if (layer.type !== 'emitter') throw Error('Expected an emitter')
  layer.settings.outputs!.fleck.sort = { by: 'distance', order: 'ascending' }
  source.data!.emitters!.unit.outputs!.offset = { mul: [{ particle: 'index' }, [0.015, 0.015, 0.35]] }
  return source
}
