import {
  blendStates,
  materialOutputs,
  materialRenderState,
  type MaterialPort,
  type MaterialProgramSpec,
  type MaterialSemantic,
  type ScalarUnit,
} from '../../material-types.ts'
import { freeze } from '../../source.ts'
import { usesEdgeFade, usesNearFade, validateLook, type Look } from './index.ts'

function scalar(
  value: number,
  min: number,
  max: number,
  unit: ScalarUnit,
  description: string,
  mode: 'absolute' | 'add' = 'absolute',
  stage: 'vertex' | 'fragment' = 'fragment',
) {
  return {
    type: 'float',
    unit,
    default: value,
    min,
    max,
    mode,
    stage,
    animatable: true,
    description,
  } as const
}
function color(rgb: readonly number[], description: string) {
  return {
    type: 'vec3',
    unit: 'linear-srgb',
    default: rgb.slice(0, 3),
    min: 0,
    max: 32,
    animatable: true,
    stage: 'fragment',
    mode: 'absolute',
    description,
  } as const
}

function parameters(d: Look) {
  const { dissolve, distort, fresnel, softDistance, vertex } = d
  const offset = (axis: string) =>
    scalar(0, -128, 128, 'ratio', 'Additive main texture ' + axis + ' offset in tiles.', 'add')
  return {
    gain: scalar(1, 0, 64, 'ratio', 'Absolute multiplier of the two-tone body, before tint.'),
    intensity: scalar(d.intensity, 0, 64, 'ratio', 'Brightness of the body and dissolve edge.'),
    alpha: scalar(d.alpha, 0, 1, 'ratio', 'Surface opacity before the final saturation.'),
    alphaBoost: scalar(d.alphaBoost, 0.2, 8, 'ratio', 'Main mask multiplier before saturation.'),
    mainPower: scalar(d.main.power, 0.2, 6, 'exponent', 'Main texture response exponent.'),
    lightColor: color(d.light, 'Bright end of the linear HDR color ramp.'),
    darkColor: color(d.dark, 'Dark end of the linear HDR color ramp.'),
    ...(d.ports.includes('uvOffsetU') && { uvOffsetU: offset('U') }),
    ...(d.ports.includes('uvOffsetV') && { uvOffsetV: offset('V') }),
    ...(d.ports.includes('dissolve') && {
      dissolve: scalar(
        0,
        -1,
        1,
        'ratio',
        'Increment added to the imported dissolve amount before saturation.',
        'add',
      ),
    }),
    ...(distort && {
      distortStrength: scalar(distort.strength, 0, 1, 'ratio', 'Strength of the two-channel texture warp.'),
    }),
    ...(dissolve && {
      edgeWidth: scalar(dissolve.edgeWidth, 0, 0.4, 'ratio', 'Width of the luminous dissolve band.'),
      edgeColor: color(dissolve.edgeColor, 'Linear HDR dissolve emission before intensity.'),
      dissolveSoftness: scalar(
        dissolve.softness,
        0.005,
        0.5,
        'ratio',
        'Half-width of the dissolve transition.',
      ),
    }),
    ...(fresnel && {
      rimPower: scalar(fresnel.power, 0.3, 8, 'exponent', 'Fresnel response exponent.'),
      rimAlpha: scalar(fresnel.alpha, 0, 1, 'ratio', 'Fraction of opacity modulated by Fresnel.'),
      rimColor: color(fresnel.color, 'Linear HDR Fresnel emission.'),
    }),
    ...(softDistance !== undefined && {
      softDistance: scalar(softDistance, 0.01, 5, 'm', 'Positive camera-axis gap for full opacity.'),
    }),
    ...(vertex && {
      vertexAmount: scalar(
        vertex.amount,
        -Math.abs(vertex.amount),
        Math.abs(vertex.amount),
        'm',
        'Signed displacement along the unit world normal, bounded by the imported amplitude.',
        'absolute',
        'vertex',
      ),
    }),
  } satisfies Record<string, MaterialPort>
}

export type UniversalParameters = ReturnType<typeof parameters>

// Only shader branches and the enabled input interface vary here. The renderer
// keys pipeline state and actual bindings separately from the shader features.
function variant(d: Look) {
  return [
    'main',
    d.ports.length > 0 && 'custom',
    d.main.polar && 'polar',
    d.vertex && 'vertex',
    d.distort && 'distort',
    d.mask && 'mask',
    usesEdgeFade(d) && 'edgeFade',
    d.dissolve && 'dissolve',
    d.dissolve?.byAlpha && 'byAlpha',
    d.fresnel && 'fresnel',
    d.softDistance !== undefined && 'soft',
    usesNearFade(d) && 'nearFade',
  ]
    .filter(Boolean)
    .join('+')
}

/** Map a validated source appearance to the same state for probes and VFX draws. */
export function universalRenderState(look: Look) {
  const displacement = Math.abs(look.vertex?.amount ?? 0)
  const localTime = [look.main, look.mask, look.vertex, look.dissolve, look.distort].some(layer =>
    layer?.scroll.some(x => x !== 0),
  )
  const resources = [...new Set(Object.values(look.textures))]
    .sort()
    .map(id => ({ id, kind: 'texture', owner: 'library', description: 'Universal effect texture' }) as const)
  return materialRenderState({
    blend: look.blend === 'add' ? blendStates.additive : blendStates.premultiplied,
    coverage: 'alpha',
    side: look.cull === 'none' ? 'double' : look.cull === 'front' ? 'back' : 'front',
    depthTest: look.depthTest === 'always' ? 'always' : 'less-equal',
    depthWrite: false,
    queue: look.queue,
    displacement,
    localTime,
    resources,
  })
}

/** Pure host description. Reading this module requires neither Three.js nor a GPU. */
export function universalSpec(look: Look, path = '/look'): MaterialProgramSpec {
  validateLook(look, path)
  const inputs = parameters(look)
  const sceneDepth = look.softDistance !== undefined
  const semantics: MaterialSemantic[] = ['tint']
  if (look.vertex) semantics.push('worldPosition')
  if (look.vertex || look.fresnel) semantics.push('worldNormal')
  if (look.fresnel) semantics.push('viewDirection')
  if (sceneDepth) semantics.push('screenUV')
  if (sceneDepth || usesNearFade(look)) semantics.push('eyeDepth')
  return freeze<MaterialProgramSpec>({
    id: look.id,
    family: look.shader,
    variant: variant(look),
    parameters: inputs,
    ports: Object.keys(inputs),
    render: universalRenderState(look),
    requirements: {
      outputs: materialOutputs,
      semantics,
      attributes: ['position', 'uv'],
      // The warp samples the same image at two coordinates. Its result and
      // the main sample are each shared by all downstream consumers.
      sampling: {
        vertex: look.vertex ? 1 : 0,
        fragment: 1 + (look.distort ? 2 : 0) + (look.mask ? 1 : 0) + (look.dissolve ? 1 : 0),
        sceneColor: 0,
        sceneDepth: sceneDepth ? 1 : 0,
      },
      // The main texture sample always uses implicit screen-space derivatives.
      sceneDepth,
      lighting: 'unlit',
      usesFragmentDerivatives: true,
    },
  })
}
