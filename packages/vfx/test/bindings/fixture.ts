import * as T from 'three/webgpu'
import { float, vec3, vec4 } from 'three/tsl'
import { blendStates, materialRenderState } from '../../src/index.ts'
import type { EffectDefinition, MaterialPort, ParticleOutput } from '../../src/types.ts'
import type { MaterialProgram } from '../../src/webgpu/program.ts'

const amount: MaterialPort = {
  type: 'float',
  unit: 'ratio',
  default: 1,
  min: 0,
  max: 1,
  stage: 'fragment',
  mode: 'absolute',
  animatable: true,
}
export function program(id = 'Probe', variant: 'color' | 'normal' | 'surface' = 'color'): MaterialProgram {
  const parameters: Record<string, MaterialPort> = {
    ...(variant === 'color' && {
      amount,
      phase: { ...amount, default: 0 },
      color: { ...amount, type: 'color', unit: 'linear-srgb', default: [1, 1, 1] },
      bias: { ...amount, stage: 'both', default: 0 },
    }),
    height: { ...amount, stage: 'vertex', min: -1, default: 0 },
  }
  return {
    spec: {
      id,
      family: 'BindingTest',
      variant,
      parameters,
      ports: Object.keys(parameters),
      requirements: {
        outputs: ['sprite', 'stretched', 'mesh'],
        attributes: ['position'],
        semantics:
          variant === 'normal'
            ? ['worldPosition', 'worldNormal']
            : variant === 'surface'
              ? ['worldPosition', 'worldNormal', 'tint', 'viewDirection', 'eyeDepth', 'screenUV']
              : ['worldPosition', 'worldNormal', 'tint'],
        sceneColor: variant === 'surface',
        sceneDepth: variant === 'surface',
      },
      // Height and bias can both move a vertex by one metre.
      render: materialRenderState({
        queue: 3230,
        displacement: variant === 'color' ? 2 : 1,
        side: 'double',
        localTime: variant === 'color',
        ...(variant !== 'normal' && { blend: blendStates.straight, coverage: 'alpha', depthWrite: false }),
      }),
    },
    vertex(ctx) {
      const shift = ctx.inputs.height as T.Node<'float'> | undefined
      const bias = ctx.inputs.bias as T.Node<'float'> | undefined
      return ctx.position.add(ctx.normal.mul(shift ?? float(0))).add(vec3(bias ?? 0, 0, 0))
    },
    create(ctx) {
      const m = new T.MeshBasicNodeMaterial()
      m.toneMapped = false
      if (variant === 'normal') {
        m.fragmentNode = vec4(ctx.normal.mul(0.5).add(0.5), 1)
      } else if (variant === 'surface') {
        const scene = ctx.sceneColor!(ctx.screenUV!)
        const depth = ctx.sampleSceneDepth!(ctx.screenUV!.add(0.01))
        const gap = ctx.sceneDepth!.add(depth).mul(0.5).sub(ctx.depth).saturate()
        const face = ctx.normal.dot(ctx.view).abs().saturate()
        m.fragmentNode = vec4(vec3(gap, face, ctx.position.z).mul(scene.xyz).mul(ctx.tint.xyz), ctx.tint.w)
      } else {
        const input = ctx.inputs
        const color = (input.color as T.Node<'vec3'> | undefined) ?? vec3(1, 1, 1)
        const amount = (input.amount as T.Node<'float'> | undefined) ?? float(1)
        const phase = (input.phase as T.Node<'float'> | undefined) ?? float(0)
        const bias = (input.bias as T.Node<'float'> | undefined) ?? float(0)
        const rgb = color.mul(vec3(amount, phase.add(bias), ctx.time))
        m.fragmentNode = vec4(rgb.mul(ctx.tint.xyz), ctx.tint.w)
      }
      return m
    },
  }
}
export function probe(material = 'Probe'): ParticleOutput {
  return {
    material,
    shape: { kind: 'sprite' },
    bindings: {
      amount: {
        curve: [
          [0, 0, 0, 0],
          [1, 1, 0, 0],
        ],
      },
      phase: { particle: 'phase' },
      color: [1, 1, 1],
      height: 0.1,
    },
  }
}
export function definition(
  count = 1,
  output: ParticleOutput = probe(),
  outputs?: Record<string, ParticleOutput>,
): EffectDefinition {
  return {
    id: 'ProbeLaunch',
    finish: 'idle',
    layers: {
      unit: {
        type: 'emitter',
        settings: {
          lifetime: 1,
          space: 'local',
          startSize: count > 100 ? 0.014 : 0.42,
          startColor: [1, 1, 1, 1],
          motion: {
            position: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            speed: [0, 0],
            shape:
              count > 100
                ? { kind: 'box', scale: [1.8, 1.6, 0.06], offset: [0, 0, 0], angles: [0, 0, 0] }
                : { kind: 'point' },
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
            velocity: {
              linear: [0.1, 0, 0],
              orbital: [0, 0, 0],
              center: [0, 0, 0],
              radial: 0,
              multiplier: 1,
            },
          },
          output,
          ...(outputs && { outputs }),
        },
      },
    },
    timeline: { shot: { kind: 'burst', layer: 'unit', count } },
  }
}
export function dynamic(count = 1): EffectDefinition {
  const a = probe()
  a.bindings = {
    amount: { param: 'level' },
    color: { param: 'wash' },
    bias: { particle: 'age' },
    phase: { particle: 'phase' },
  }
  const b = probe()
  b.bindings = {
    color: { attribute: 'shade' },
    phase: { particle: 'phase' },
    bias: { param: 'level' },
    amount: { particle: 'age' },
  }
  const d = definition(count, a, { twin: b })
  d.params = {
    level: { read: 'live', type: 'float', unit: 'ratio', default: 0.25, range: [0, 1] },
    wash: { read: 'live', type: 'color', space: 'linear-srgb', default: [1, 0.8, 0.6] },
  }
  d.data = { emitters: { unit: { attributes: { shade: { type: 'vec3', init: [2, -0.2, 0.4] } } } } }
  return d
}

/** The largest legal dynamic layout, consuming all five extra attributes. */
export function packed(count: number) {
  const output = probe('Packed')
  const parameters: Record<string, MaterialPort> = {}
  const bindings: NonNullable<ParticleOutput['bindings']> = {}
  const params: NonNullable<EffectDefinition['params']> = {}
  for (let i = 0; i < 20; i++) {
    const key = 'p' + String(i).padStart(2, '0')
    parameters[key] = amount
    bindings[key] = { param: key }
    params[key] = { read: 'live', unit: 'ratio', type: 'float', range: [0, 1], default: i / 20 }
  }
  output.bindings = bindings
  const fx = definition(count, output)
  fx.params = params
  const material: MaterialProgram = {
    spec: {
      id: 'Packed',
      family: 'BindingTest',
      variant: 'packed',
      parameters,
      ports: Object.keys(parameters),
      requirements: { outputs: ['sprite'], semantics: [], attributes: ['position'] },
      render: materialRenderState({ queue: 3230 }),
    },
    create(ctx) {
      const m = new T.MeshBasicNodeMaterial()
      m.toneMapped = false
      const values = Object.values(ctx.inputs) as T.Node<'float'>[]
      const average = (a: number, b: number) =>
        values
          .slice(a, b)
          .reduce((x, y) => x.add(y))
          .div(b - a)
      m.fragmentNode = vec4(average(0, 8), average(8, 16), average(16, 20), 1)
      return m
    },
  }
  return { fx, material }
}
