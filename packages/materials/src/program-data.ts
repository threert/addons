import { describe, resolveInstance, validatePreset, type MaterialId, type Preset } from './catalog.ts'
import { copyJSON } from './instance-source.ts'
import { materialOutputs } from './material-contract.generated.ts'
import { catalogTextureSlots, textureMaskMode, type TextureSlots } from './texture-slots.ts'
import { MaterialError, plain, requireAttributes, type Description, type Parameter } from './parameters.ts'
import {
  readProgramOptions,
  resolveProgramRender,
  type MaterialProgramOptions,
  type MaterialProgramSpec,
  type MaterialPort,
} from './program-spec.ts'

export interface CatalogProgramSpec extends MaterialProgramSpec {
  readonly family: MaterialId
  readonly requirements: Description['requirements']
}

export interface MaterialProgramPlan {
  readonly spec: CatalogProgramSpec
  readonly preset: { readonly type: MaterialId; readonly inputs: Readonly<Preset['inputs']> }
  readonly origins: Readonly<Record<string, string>>
}

/** Context slots are separate from named material parameters. The host
 * RGBA multiplier acts after the surface has used its own RGB tint. */
export const materialContextPorts = Object.freeze({
  time: Object.freeze({ type: 'float', default: 0, min: 0, unit: 's', stage: 'fragment', mode: 'absolute' }),
  tint: Object.freeze({
    type: 'vec4',
    default: Object.freeze([1, 1, 1, 1]),
    min: 0,
    unit: 'linear-srgb',
    stage: 'fragment',
    mode: 'multiply',
    alpha: 'straight',
    alphaMax: 1,
  }),
} as const)

function port(p: Parameter, value: Preset['inputs'][string]): MaterialPort {
  const common = {
    type: p.type,
    default: value,
    unit: p.unit,
    mode: p.mode,
    stage: p.stage,
    animatable: p.animatable,
    description: p.description,
  }
  if (p.type === 'enum') return Object.freeze({ ...common, choices: Object.freeze(Object.keys(p.variants)) })
  return Object.freeze({
    ...common,
    min: p.type === 'color' ? 0 : p.min,
    max: p.type === 'color' ? 1 : p.max,
  })
}

// Keep this in lockstep with graph selection in fabricSurface and Three's
// MeshPhysicalNodeMaterial.useDispersion. All other preset values are uniforms.
function graphVariant({ type, inputs }: Preset) {
  if (type === 'FabricMaterial@1') return type + '/' + inputs.preset
  if (type === 'CrystalMaterial@1')
    return type + (Number(inputs.dispersionStrength) > 0 ? '/dispersive' : '/single')
  return type
}

function presetSampling(type: MaterialId, textures?: TextureSlots) {
  // Skin reads its diffusion table per direct light. Crystal delegates
  // transmission to the renderer. Neither total is known at inspection.
  switch (type) {
    case 'LavaMaterial@1':
    case 'RockMaterial@1':
    case 'DissolveMaterial@1':
    case 'EnergyMaterial@1':
    case 'FabricMaterial@1': {
      // applyContext samples each enabled map once. Coverage and opacity
      // share the mask node even when they both use it.
      const fragment = Number(!!textures?.albedoMap) + Number(!!textures?.maskMap)
      return Object.freeze({ vertex: 0, fragment, sceneColor: 0, sceneDepth: 0 })
    }
  }
}

function programRequirements(entry: Description, { inputs }: Preset): Description['requirements'] {
  const { requirements } = entry
  // The native energy shell reads a geometry normal. In a program its rim
  // uses the host's world normal, including the frame derived for strips.
  if (entry.id === 'EnergyMaterial@1') {
    return Object.freeze({
      ...requirements,
      outputs: materialOutputs,
      attributes: Object.freeze(['position']),
    })
  }
  if (entry.id === 'FabricMaterial@1' && inputs.preset === 'velvet') {
    return Object.freeze({
      ...requirements,
      semantics: Object.freeze([...requirements.semantics, 'viewDirection'] as const),
    })
  }
  return requirements
}

/**
 * Data-only preparation for a sparse preset or a versioned material instance.
 * Explicit layers win first. The final fabric preset then fills inherited defaults.
 */
export function inspectMaterialProgram(
  source: unknown,
  options: MaterialProgramOptions = {},
): MaterialProgramPlan {
  const {
    id,
    render: overrides,
    attributes,
    textures: refs,
  } = readProgramOptions(options, ['attributes', 'textures'])
  const textures = refs === undefined ? undefined : catalogTextureSlots(refs)
  if (
    attributes !== undefined &&
    (!Array.isArray(attributes) || !attributes.every(a => typeof a === 'string'))
  ) {
    throw new MaterialError(
      'INVALID_ATTRIBUTES',
      '/options/attributes',
      attributes,
      'string[]',
      'Provide an array of geometry attribute names.',
    )
  }
  const instance = plain(source) && Object.hasOwn(source, 'format') ? resolveInstance(source) : undefined
  const preset = instance?.preset ?? validatePreset(copyJSON(source))
  const entry = describe(preset.type)
  const required = programRequirements(entry, preset)
  const sampling = presetSampling(preset.type, textures)
  const requirements = Object.freeze({
    ...required,
    ...(sampling && { sampling }),
    ...(textures &&
      !required.attributes.includes('uv') && {
        attributes: Object.freeze([...required.attributes, 'uv']),
      }),
  })
  if (attributes) requireAttributes(entry.id, requirements.attributes, attributes)
  const ports = Object.keys(entry.parameters).filter(key => entry.parameters[key].animatable)
  const parameters = Object.fromEntries(
    Object.entries(entry.parameters).map(([name, parameter]) => [name, port(parameter, preset.inputs[name])]),
  )
  const origins =
    instance?.origins ??
    Object.fromEntries(
      Object.keys(parameters).map(name => [
        name,
        Object.hasOwn((source as Preset).inputs, name) ? 'base' : 'default',
      ]),
    )
  const { render: native } = entry
  const open = native.coveragePresets?.includes(String(preset.inputs.preset))
  const state = resolveProgramRender(open ? { ...native, coverage: 'alpha-to-coverage' } : native, overrides)
  const render =
    textures?.maskMap && state.coverage === 'solid'
      ? Object.freeze({ ...state, coverage: 'cutout' as const })
      : state
  const variant =
    graphVariant(preset) +
    (textures ? '/' + Object.keys(textures).join('+') : '') +
    (textures?.maskMap ? '/' + textureMaskMode(render) : '')
  const spec: CatalogProgramSpec = Object.freeze({
    id: id ?? entry.id.split('@')[0],
    family: entry.id,
    ports: Object.freeze(ports),
    parameters: Object.freeze(parameters),
    ...(textures && { textures }),
    requirements,
    variant,
    render,
  })
  return Object.freeze({
    spec,
    origins: Object.freeze(origins),
    preset: Object.freeze({ type: preset.type, inputs: Object.freeze(preset.inputs) }),
  })
}
