import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { bool, dFdx, dFdy, screenSize, screenUV, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { glowBand } from '../fields.ts'
import { heatRamp, valueNoise2D } from '../functions/index.ts'
import { MaterialError } from '../parameters.ts'
import {
  blendStates,
  materialOutputs,
  materialRenderState,
  type MaterialSemantic,
} from '../material-contract.generated.ts'
import { registerProgram } from '../program-cache.ts'
import { floatInput, validateContext } from '../program-inputs.ts'
import { readProgramOptions, resolveProgramRender, type MaterialRenderOptions } from '../program-spec.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import type { MaterialContext, MaterialProgram, MaterialProgramSpec, MaterialPort } from '../program-types.ts'
import { displaceVertex, refractScene, softParticleFade } from './effects.ts'
import { checkedSample } from './inputs.ts'

export interface ShockwaveOptions {
  readonly id?: string
  readonly render?: MaterialRenderOptions
  /** Each switch removes the associated graph, resource request and parameter. */
  readonly refraction?: boolean
  readonly softParticles?: boolean
  readonly displacement?: boolean
}

function parameter(
  value: number,
  min: number,
  max: number,
  unit: string,
  stage: MaterialPort['stage'],
  description: string,
) {
  return Object.freeze({
    type: 'float',
    unit,
    default: value,
    min,
    max,
    animatable: true,
    mode: 'absolute',
    stage,
    description,
  } as const)
}
const wave = {
  progress: parameter(
    0.45,
    0,
    1,
    'ratio',
    'both',
    'Normalized wave age. Bind particle age divided by lifetime.',
  ),
  width: parameter(0.085, 0.015, 0.18, 'radius', 'both', 'Wave width relative to the maximum radius.'),
  gain: parameter(1.6, 0, 12, 'ratio', 'fragment', 'Emission intensity in linear light.'),
  height: parameter(0.055, -0.2, 0.2, 'm', 'vertex', 'Signed crest displacement along the world normal.'),
  distortion: parameter(0.016, -0.1, 0.1, 'screen-height', 'fragment', 'Signed maximum screen displacement.'),
  softness: parameter(0.12, 0, 2, 'm', 'fragment', 'Intersection fade distance along the view axis.'),
}
const color = Object.freeze({
  type: 'vec3',
  unit: 'linear-srgb',
  default: Object.freeze([0.04, 0.57, 1.15] as const),
  min: 0,
  max: 8,
  animatable: true,
  mode: 'absolute',
  stage: 'fragment',
  description: 'Linear HDR crest color.',
} as const)

function control(context: MaterialContext, key: keyof typeof wave) {
  const spec = wave[key]
  return floatInput(context, key, spec.default).clamp(spec.min, spec.max)
}
function waveColor(context: MaterialContext) {
  if (!Object.hasOwn(context.inputs, 'color')) return vec3(...color.default)
  return (context.inputs.color as Node<'vec3'>).clamp(color.min, color.max)
}

// Both stages agree on phase. Only the luminous skin uses high-frequency
// turbulence, so a coarse grid still gives a smooth crest.
function profile(context: MaterialContext) {
  const age = control(context, 'progress')
  const width = control(context, 'width')
  const p = context.uv.mul(2).sub(1)
  const r = p.length()
  const radius = age.sqrt().mul(0.89).add(0.035)
  const envelope = smoothstep(0, 0.045, age)
    .mul(smoothstep(0.72, 1, age).oneMinus())
    .mul(smoothstep(0.9, 1, r).oneMinus())
  return { width, p, envelope, distance: r.sub(radius) }
}

function vertex(context: MaterialContext) {
  const { distance, width, envelope } = profile(context)
  const x = distance.div(width)
  const lift = x.mul(x).negate().exp2().mul(control(context, 'height')).mul(envelope)
  return displaceVertex(context.position, context.normal, lift)
}

function surface(context: MaterialContext, soft: boolean, distort: boolean) {
  const { width, p, envelope, distance } = profile(context)
  const time = context.time
  const turbulence = valueNoise2D(p.add(vec2(0.07, -0.09).mul(time)), { scale: 9, seed: 43 })
  const filament = valueNoise2D(p.add(vec2(-0.03, 0.05).mul(time)), { scale: 32, seed: 91 })
  const d = distance.add(turbulence.sub(0.5).mul(0.52).add(filament.sub(0.5).mul(0.13)).mul(width))
  const halo = glowBand(d, width)
  const crest = glowBand(d, width.mul(0.19))
  const echo = glowBand(d.add(width.mul(turbulence.mul(0.3).add(1.2))), width.mul(0.09)).mul(
    smoothstep(0.2, 0.75, filament),
  )
  const glow = halo.mul(0.22).add(crest.mul(0.9)).add(echo.mul(0.57))
  const tint = waveColor(context)
  const spectrum = heatRamp(crest.mul(0.64).add(halo.mul(0.34)).add(echo.mul(0.32)), {
    cold: tint.mul(0.23),
    warm: tint,
    hot: tint.sqrt().mul(1.38).add(0.4),
  })
  const gain = control(context, 'gain')
  let rgb = spectrum.mul(context.tint.rgb).mul(gain).mul(glow.add(0.17))
  let alpha = halo
    .mul(0.52)
    .add(crest.mul(0.54))
    .add(echo.mul(0.55))
    .saturate()
    .mul(envelope)
    .mul(context.tint.a)

  if (soft) {
    const scene =
      context.sceneDepth ?? checkedSample(context.sampleSceneDepth!(context.screenUV ?? screenUV), 'float')
    alpha = alpha.mul(softParticleFade(scene, context.depth, control(context, 'softness')))
  }
  if (distort) {
    // Follow the actual projected shape, including rotation and foreshortening.
    // The signed pressure bends light in opposite directions across the crest.
    const slope = vec2(dFdx(d), dFdy(d))
    const direction = slope.div(slope.length().max(1e-7))
    const aspect = vec2(screenSize.y.div(screenSize.x.max(1)), 1)
    const pressure = d.div(width).mul(halo).mul(1.9).clamp(-1, 1)
    const offset = direction.mul(aspect).mul(pressure).mul(control(context, 'distortion')).mul(envelope)
    rgb = rgb.add(refractScene(context, offset, { guardDepth: soft }).rgb)
  } else {
    alpha = alpha.mul(smoothstep(0, 0.15, gain))
  }

  const material = new MeshBasicNodeMaterial()
  material.maskShadowNode = bool(false)
  material.colorNode = vec4(rgb, alpha.saturate())
  return material
}

/** Animated wave on a UV disc or plane. Bind progress to normalized age.
 * Disable refraction or softParticles explicitly when a capture is unavailable.
 * The host applies vertex() before projecting. Use a subdivided mesh for visible lift. */
export function shockwaveProgram(options: ShockwaveOptions = {}): MaterialProgram {
  const {
    id = 'shockwave',
    render: overrides,
    softParticles = true,
    refraction = true,
    displacement = true,
  } = readProgramOptions(options, ['softParticles', 'refraction', 'displacement'])
  for (const flag of [softParticles, refraction, displacement]) {
    if (typeof flag !== 'boolean') throw new TypeError('Expected boolean shockwave feature flags')
  }
  const { progress, width, gain, height, softness, distortion } = wave
  const phase = (p: MaterialPort) => (displacement ? p : Object.freeze({ ...p, stage: 'fragment' as const }))
  const parameters = Object.freeze({
    progress: phase(progress),
    width: phase(width),
    gain,
    color,
    ...(displacement && { height }),
    ...(softParticles && { softness }),
    ...(refraction && { distortion }),
  })
  const semantics: MaterialSemantic[] = ['tint']
  if (displacement) semantics.push('worldPosition', 'worldNormal')
  if (refraction || softParticles) semantics.push('screenUV')
  if (softParticles) semantics.push('eyeDepth')
  const requirements = Object.freeze({
    outputs: materialOutputs,
    semantics: Object.freeze(semantics),
    attributes: Object.freeze(['position', 'uv']),
    usesFragmentDerivatives: true,
    lighting: 'unlit' as const,
    sceneColor: refraction,
    sceneDepth: softParticles,
  })
  const render = resolveProgramRender(
    materialRenderState({
      blend: blendStates.straight,
      coverage: 'alpha',
      side: 'double',
      depthWrite: false,
      queue: 3000,
      displacement: displacement ? height.max : 0,
      localTime: true,
      resources: Object.freeze([]),
    }),
    overrides,
  )
  const spec: MaterialProgramSpec = Object.freeze({
    id,
    family: 'ShockwaveMaterial@1',
    parameters,
    requirements,
    ports: Object.freeze(Object.keys(parameters)),
    render,
    variant: [
      'ShockwaveMaterial@1',
      refraction && 'refraction',
      softParticles && 'softParticles',
      displacement && 'displacement',
    ]
      .filter(Boolean)
      .join('/'),
  })
  function validate(context: MaterialContext) {
    validateContext(spec, context)
    if (refraction && !context.sceneColor) {
      throw new MaterialError(
        'MISSING_SAMPLER',
        '/context/sceneColor',
        undefined,
        'function',
        'Refraction requires a scene color sampler. Disable refraction if no color copy is available.',
      )
    }
    // The destination guard must be able to sample away from the center.
    if (softParticles && !context.sampleSceneDepth && (refraction || !context.sceneDepth)) {
      throw new MaterialError(
        'MISSING_SAMPLER',
        '/context/sampleSceneDepth',
        undefined,
        'function',
        'Soft particles require scene depth. With refraction enabled, provide depth sampling at offset coordinates.',
      )
    }
  }
  const program = Object.freeze({
    spec,
    create(context: MaterialContext) {
      validate(context)
      const material = surface(context, softParticles, refraction)
      material.name = id
      return writeRenderState(material, render)
    },
    ...(displacement && { vertex }),
  })
  registerProgram(program, validate)
  return program
}
