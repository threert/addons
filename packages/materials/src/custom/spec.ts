import { choice, freeze, id, names, object, readParameters, valueTypes } from '../composition/checks.ts'
import {
  materialOutputs,
  materialRenderState,
  materialSemantics,
  type MaterialProgramSpec,
} from '../material-contract.generated.ts'
import { MaterialError } from '../parameters.ts'
import { readProgramOptions, resolveProgramRender } from '../program-spec.ts'
import { streamIssues } from '../stream-check.generated.ts'
import { readTextureSlots } from '../texture-slots.ts'
import type { CustomMaterialDefinition, CustomParameters, CustomTextures } from './types.ts'

export function invalid(path: string, value: unknown, expected: unknown): never {
  throw new MaterialError(
    'INVALID_CUSTOM_MATERIAL',
    path,
    value,
    expected,
    'Check the custom material declaration and shader stage.',
  )
}

const stages = ['vertex', 'fragment', 'both'] as const
function ports(source: unknown, vertex: boolean) {
  const parameters = names(source ?? {}, '/parameters')
  const normalized: Record<string, unknown> = {}
  const locations = new Map<string, (typeof stages)[number]>()
  for (const [name, raw] of Object.entries(parameters)) {
    const path = '/parameters/' + name
    const { stage, ...p } = object(raw, path)
    const location =
      stage === undefined ? (vertex ? 'both' : 'fragment') : choice(stage, stages, path + '/stage')
    if (!vertex && location !== 'fragment') invalid(path + '/stage', location, 'fragment')
    locations.set(name, location)
    normalized[name] =
      p.type === 'color' ? p : { type: 'float', unit: 'ratio', min: -65504, max: 65504, ...p }
  }
  const result = readParameters(normalized)
  return Object.fromEntries(
    Object.entries(result).map(([name, p]) => [name, { ...p, stage: locations.get(name)! }]),
  )
}
function requirements(raw: Partial<MaterialProgramSpec['requirements']>, vertex: boolean) {
  object(raw, '/requirements', [
    'outputs',
    'attributes',
    'semantics',
    'streams',
    'sceneColor',
    'sceneDepth',
    'usesFragmentDerivatives',
    'sampling',
  ])
  const outputs =
    raw.outputs ?? (raw.streams ? (['mesh'] as const) : (['mesh', 'sprite', 'stretched'] as const))
  const attributes = raw.attributes ?? ['position', 'normal', 'uv']
  const semantics = raw.semantics ?? (['worldPosition', 'worldNormal', 'tint'] as const)
  if (!outputs.length) invalid('/requirements/outputs', outputs, 'at least one output')
  for (const [name, list] of Object.entries({ outputs, attributes, semantics })) {
    const at = '/requirements/' + name
    if (!Array.isArray(list) || new Set(list).size !== list.length) invalid(at, list, 'unique names')
    for (const [i, item] of list.entries()) {
      if (name === 'attributes') id(item, at + '/' + i)
      else choice(item, name === 'outputs' ? materialOutputs : materialSemantics, at + '/' + i)
    }
  }
  for (const key of ['sceneColor', 'sceneDepth', 'usesFragmentDerivatives'] as const)
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean')
      invalid('/requirements/' + key, raw[key], 'boolean')
  if (raw.sampling !== undefined) {
    const keys = ['vertex', 'fragment', 'sceneColor', 'sceneDepth'] as const
    object(raw.sampling, '/requirements/sampling', keys)
    for (const key of keys) {
      const count = raw.sampling[key]
      if (!Number.isSafeInteger(count) || count < 0)
        invalid('/requirements/sampling/' + key, count, 'nonnegative integer')
    }
  }
  if (raw.streams !== undefined) {
    const path = '/requirements/streams'
    if (!Array.isArray(raw.streams) || !raw.streams.length) invalid(path, raw.streams, 'nonempty list')
    for (const [i, s] of raw.streams.entries()) {
      const at = path + '/' + i
      object(s, at, ['attribute', 'type', 'stage'])
      id(s.attribute, at + '/attribute')
      choice(s.type, valueTypes, at + '/type')
      choice(s.stage, stages, at + '/stage')
    }
    const [issue] = streamIssues(raw.streams)
    if (issue) invalid(path + '/' + issue.index + '/' + issue.field, raw.streams[issue.index], issue.message)
  }
  return {
    ...raw,
    outputs,
    attributes,
    semantics,
    lighting: 'unlit' as const,
    ...(vertex && { customVaryings: 1 }),
  }
}

export function customSpec<P extends CustomParameters, T extends CustomTextures>(
  declaration: CustomMaterialDefinition<P, T>,
): MaterialProgramSpec {
  const { vertex, fragment, ...fields } = declaration
  if (typeof fragment !== 'function') invalid('/fragment', fragment, 'a TSL fragment builder')
  if (vertex !== undefined && typeof vertex !== 'function') invalid('/vertex', vertex, 'a TSL vertex builder')
  const data = readProgramOptions(fields, [
    'variant',
    'parameters',
    'textures',
    'requirements',
    'displacement',
  ])
  const key = id(data.id, '/id')
  const variant = data.variant ?? key
  if (typeof variant !== 'string' || !variant.length) invalid('/variant', variant, 'nonempty key')
  const displacement = data.displacement ?? 0
  if (!Number.isFinite(displacement) || displacement < 0 || (!vertex && displacement !== 0))
    invalid('/displacement', displacement, 'nonnegative bound with a vertex builder')
  const parameters = ports(data.parameters, !!vertex)
  const textures = data.textures === undefined ? undefined : readTextureSlots(data.textures)
  for (const [name, slot] of Object.entries(textures ?? {})) {
    if (Object.hasOwn(parameters, name))
      invalid('/textures/' + name, name, 'distinct parameter and texture names')
    if (!vertex && slot.stage !== 'fragment') invalid('/textures/' + name + '/stage', slot.stage, 'fragment')
  }
  const needs = requirements(data.requirements ?? {}, !!vertex)
  const render = resolveProgramRender(materialRenderState({ localTime: true, displacement }), data.render)
  return freeze({
    id: key,
    domain: 'surface',
    family: 'CustomMaterial@1',
    variant: JSON.stringify([variant, parameters, textures, needs]),
    parameters,
    ports: Object.keys(parameters),
    ...(textures && { textures }),
    requirements: needs,
    render,
  })
}
