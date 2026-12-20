import * as T from 'three/webgpu'
import { float, vec3, vec4 } from 'three/tsl'
import { blendStates, materialRenderState } from '../../src/index.ts'
import type { MaterialProgram } from '../../src/webgpu/program.ts'
import type { BeamBinding, EffectDefinition, Layer, MaterialPort, ParticleOutput } from '../../src/types.ts'
import { straight } from './fixture.ts'

function ratio(value: number): MaterialPort {
  return {
    type: 'float',
    unit: 'ratio',
    min: 0,
    max: 1,
    default: value,
    animatable: true,
    mode: 'absolute',
    stage: 'fragment',
  }
}
const parameters: Record<string, MaterialPort> = {
  phase: ratio(0.35),
  fade: ratio(0.5),
  level: ratio(0.8),
  lift: { ...ratio(0), unit: 'm', min: -0.4, max: 0.4, stage: 'vertex' },
  dye: { ...ratio(0), type: 'color', unit: 'linear-srgb', default: [1, 1, 1] },
}
export const band: MaterialProgram = {
  spec: {
    id: 'Band',
    family: 'Beam',
    variant: 'probe',
    parameters,
    ports: Object.keys(parameters),
    requirements: {
      outputs: ['trail', 'ribbon'],
      semantics: ['worldPosition', 'tint'],
      attributes: ['position'],
    },
    render: materialRenderState({
      queue: 3100,
      displacement: 0.4,
      side: 'double',
      localTime: true,
      blend: blendStates.straight,
      coverage: 'alpha',
    }),
  },
  vertex({ inputs, position }) {
    return position.add(vec3(0, (inputs.lift ?? float(0)) as T.Node<'float'>, 0))
  },
  create({ inputs, time, tint }) {
    const mat = new T.MeshBasicNodeMaterial()
    mat.toneMapped = false
    mat.fog = false
    const red = (inputs.phase ?? float(0.35)) as T.Node<'float'>
    const green = ((inputs.fade ?? float(0.5)) as T.Node<'float'>).mul(
      (inputs.level ?? float(0.8)) as T.Node<'float'>,
    )
    const dye = (inputs.dye ?? vec3(1)) as T.Node<'vec3'>
    mat.fragmentNode = vec4(vec3(red, green, time).mul(dye).mul(tint.xyz), tint.w)
    return mat
  },
}

function layer(bindings?: Record<string, BeamBinding>): Layer {
  return {
    type: 'ribbon',
    settings: {
      path: 'route',
      material: 'Band',
      segments: 64,
      ...(bindings && { bindings }),
      uv: { tileLength: 0.7, offset: -0.2, scroll: 1.5 },
    },
    inputs: { width: 0.16 },
  }
}
function live(lift: number, mid: number): Layer {
  return layer({
    lift,
    phase: { particle: 'phase' },
    fade: {
      curve: [
        [0, 0.2],
        [0.5, mid],
        [1, 0.2],
      ],
    },
    level: { param: 'brightness' },
    dye: { param: 'dye' },
  })
}
export function programDefinition(): EffectDefinition {
  return {
    id: 'BeamShader',
    paths: { route: straight },
    params: {
      brightness: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.5, read: 'live' },
      dye: { type: 'color', space: 'linear-srgb', default: [1, 1, 1], read: 'live' },
    },
    layers: { upper: live(0.35, 1), lower: live(-0.35, 0.4), defaults: layer() },
    timeline: {
      top: { kind: 'window', layer: 'upper', duration: 1 },
      bottom: { kind: 'window', layer: 'lower', duration: 1 },
      center: { kind: 'window', layer: 'defaults', duration: 1 },
    },
  }
}

function trail(lift: number, mid: number): ParticleOutput {
  return {
    material: 'Band',
    shape: {
      kind: 'trail',
      width: [
        [0, 0.16],
        [1, 0.16],
      ],
      lifetime: 1,
      space: 'world',
      minVertexDistance: 0,
      dieWithParticles: false,
      inheritParticleColor: true,
      sizeAffectsWidth: false,
    },
    bindings: {
      lift,
      phase: { particle: 'phase' },
      fade: {
        curve: [
          [0, 0.2],
          [0.5, mid],
          [1, 0.2],
        ],
      },
      level: { param: 'brightness' },
      dye: { param: 'dye' },
    },
  }
}
export function trailDefinition(): EffectDefinition {
  const { params } = programDefinition()
  return {
    id: 'ParticleRibbon',
    params,
    layers: {
      unit: {
        type: 'emitter',
        settings: {
          importance: 'primary',
          lifetime: 1,
          space: 'local',
          startSize: 1,
          startColor: [1, 1, 1, 1],
          motion: {
            position: [-2, 0, 0],
            rotation: [0, 0, 0, 1],
            shape: { kind: 'point' },
            speed: [0, 0],
            startRotation: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            angularVelocity: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            gravity: [0, 0, 0],
            velocity: { linear: [4, 0, 0], orbital: [0, 0, 0], center: [0, 0, 0], radial: 0, multiplier: 1 },
          },
          output: trail(0.35, 1),
          outputs: { lower: trail(-0.35, 0.4) },
        },
      },
    },
    timeline: { launch: { kind: 'burst', layer: 'unit', count: 1 } },
  }
}

/** Independent channels check world vectors, local UV and both scene samplers. */
export const receiver: MaterialProgram = {
  spec: {
    id: 'Receiver',
    family: 'Beam',
    variant: 'receiver',
    parameters: {},
    ports: [],
    requirements: {
      outputs: ['ribbon'],
      attributes: ['position', 'uv'],
      sceneColor: true,
      sceneDepth: true,
      semantics: ['stripUV', 'screenUV', 'worldPosition', 'worldNormal', 'viewDirection', 'eyeDepth'],
    },
    render: materialRenderState({ queue: 3110, side: 'double' }),
  },
  create({ position, normal, view, depth, uv, screenUV, sceneColor, sceneDepth, sampleSceneDepth }) {
    if (!screenUV || !sceneColor || !sceneDepth || !sampleSceneDepth) throw Error('Missing receiver inputs')
    const mat = new T.MeshBasicNodeMaterial()
    mat.toneMapped = false
    mat.fog = false
    const red = normal.dot(view).mul(0.5).add(sceneColor(screenUV).x.mul(0.4))
    const green = position.x.mul(0.08).add(depth.mul(0.05)).add(sceneDepth.mul(0.04))
    const blue = uv.x.mul(0.4).add(sampleSceneDepth(uv).mul(0.06))
    mat.fragmentNode = vec4(red, green, blue, 1)
    return mat
  },
}
