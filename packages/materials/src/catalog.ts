import { generatedPresetSchema } from './preset-schema.generated.ts'
import { catalog } from './catalog-data.ts'
export { catalog }
export * from './instances.ts'
export {
  inspectMaterialProgram,
  materialContextPorts,
  type CatalogProgramSpec,
  type MaterialProgramPlan,
} from './program-data.ts'
export type { MaterialResource } from './parameters.ts'
export type { MaterialProgramOptions } from './program-spec.ts'
export { catalogTextureInputs, type CatalogTextureBindings } from './texture-slots.ts'
export * from './material-contract.generated.ts'
import {
  MaterialError,
  checked,
  pointer,
  plain,
  requireAttributes,
  resolveOptions,
  timeSeconds,
} from './parameters.ts'
import type { Description, Vector3Value } from './parameters.ts'
export { MaterialError, timeSeconds, checked, resolveOptions }
export type {
  Color3,
  Vector3Value,
  Description,
  Parameters,
  Parameter,
  Options,
  Values,
  Variant,
} from './parameters.ts'
export type MaterialId = (typeof catalog)[number]['id']
export type MaterialInput = number | Vector3Value | string
export type Preset = { type: MaterialId; inputs: Record<string, MaterialInput> }

export function describe(id: string): Description & { id: MaterialId } {
  const entry = catalog.find(d => d.id === id)
  if (!entry) {
    const suggestions = catalog.filter(d => d.id.split('@')[0] === id.split('@')[0]).map(d => d.id)
    throw new MaterialError(
      'UNKNOWN_MATERIAL',
      '/type',
      id,
      suggestions.length ? suggestions : catalog.map(d => d.id),
      'Use a registered material name with its major version.',
    )
  }
  return entry
}

export function search(query = '', attributes?: readonly string[]) {
  const terms = [
    ...new Set(
      query
        .trim()
        .toLowerCase()
        .split(/[\s,\uFF0C]+/)
        .filter(Boolean),
    ),
  ]
  return catalog
    .flatMap((entry: Description) => {
      if (attributes && !entry.requirements.attributes.every(a => attributes.includes(a))) return []
      const fields = [
        entry.id,
        entry.label,
        ...entry.tags,
        ...Object.keys(entry.parameters),
        ...(entry.parameters.preset?.type === 'enum'
          ? Object.entries(entry.parameters.preset.variants).flatMap(([k, v]) => [k, v.label, v.description])
          : []),
        entry.base,
        entry.description,
      ].map(x => x.toLowerCase())
      const matches = terms.filter(word =>
        fields.some(f => f.includes(word) || (f.length > 1 && word.includes(f))),
      )
      if (terms.length && !matches.length) return []
      return [
        {
          id: entry.id,
          label: entry.label,
          description: entry.description,
          requirements: entry.requirements,
          matches,
        },
      ]
    })
    .sort((a, b) => b.matches.length - a.matches.length)
}

export function checkGeometry(id: string, attributes: readonly string[]) {
  requireAttributes(id, describe(id).requirements.attributes, attributes)
}

export function validatePreset(raw: unknown, attributes?: readonly string[]): Preset {
  if (!plain(raw))
    throw new MaterialError('INVALID_PRESET', '', raw, 'object', 'Provide an object with type and inputs.')
  for (const key of Object.keys(raw)) {
    if (key !== 'type' && key !== 'inputs')
      throw new MaterialError(
        'UNKNOWN_FIELD',
        '/' + pointer(key),
        raw[key],
        ['type', 'inputs'],
        'Only type and inputs are allowed.',
      )
  }
  if (typeof raw.type !== 'string')
    throw new MaterialError(
      'MISSING_TYPE',
      '/type',
      raw.type,
      catalog.map(d => d.id),
      'Provide a versioned material name.',
    )
  const desc = describe(raw.type)
  if (!Object.hasOwn(raw, 'inputs') || !plain(raw.inputs))
    throw new MaterialError(
      'INVALID_INPUTS',
      '/inputs',
      raw.inputs,
      'object',
      'Provide inputs. Use an empty object to accept all defaults.',
    )
  if (attributes) checkGeometry(desc.id, attributes)
  return { type: desc.id, inputs: resolveOptions(desc.parameters, raw.inputs) }
}

/** A fresh JSON Schema 2020-12 snapshot. All validation rules come from the
 * same Zod authoring schema as the published preset document. */
export function presetSchema(id?: string) {
  const family = id === undefined ? undefined : describe(id).id
  const schema = generatedPresetSchema()
  if (family) schema.oneOf = schema.oneOf.filter(branch => branch.properties.type.const === family)
  return schema
}

export {
  functionCatalog,
  type FunctionDescriptor,
  type FunctionName,
  type FunctionParameter,
} from './functions/catalog.ts'
