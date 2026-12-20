import { INSTANCE_FORMAT } from './catalog-data.ts'
import { describe, validatePreset, type MaterialId, type Preset } from './catalog.ts'
import { checked, MaterialError, plain, pointer, type Parameters } from './parameters.ts'
import {
  copyJSON,
  inspectSource,
  readSource,
  type InstanceSource,
  type InstanceDiagnostic,
} from './instance-source.ts'

export type { InstanceSource, InstanceDiagnostic }
export { INSTANCE_FORMAT }

export interface InstanceLayer {
  id: string
  inputs: Preset['inputs']
}

export interface InstanceDocument {
  format: typeof INSTANCE_FORMAT
  base: Preset
  layers: InstanceLayer[]
  source?: InstanceSource
}

export interface InstanceImportRequest {
  target: MaterialId
  source: InstanceSource
}

export interface ResolvedInstance {
  /** Editable, sparse overrides. Delete a field and resolve again to inherit its parent value. */
  document: InstanceDocument
  /** Complete render inputs, including defaults for the final preset. */
  preset: Preset
  /** 'default', 'base', or the id of the last layer that explicitly supplied the field. */
  origins: Record<string, string>
  diagnostics: InstanceDiagnostic[]
}

function record(raw: unknown, path: string, allowed: readonly string[]) {
  if (!plain(raw))
    throw new MaterialError('INVALID_INSTANCE', path, raw, 'object', 'Provide a material instance object.')
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      throw new MaterialError(
        'UNKNOWN_FIELD',
        path + '/' + pointer(key),
        raw[key],
        allowed,
        'Use only public instance fields.',
      )
    }
  }
  return raw
}

function entryAt(id: unknown, path: string) {
  if (typeof id !== 'string')
    throw new MaterialError('MISSING_TYPE', path, id, 'string', 'Specify a versioned material name.')
  try {
    return describe(id)
  } catch (error) {
    if (!(error instanceof MaterialError)) throw error
    throw new MaterialError(error.code, path, error.received, error.expected, error.hint)
  }
}

// Validate even overridden fields. A reset must never reveal an invalid parent.
function inputsAt(raw: unknown, spec: Parameters, path: string): Preset['inputs'] {
  if (!plain(raw))
    throw new MaterialError('INVALID_INPUTS', path, raw, 'object', 'Inputs must be a plain object.')
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, checked(spec, key, value, path)]))
}

function finish(
  document: InstanceDocument,
  diagnostics: InstanceDiagnostic[],
  attributes?: readonly string[],
): ResolvedInstance {
  const inputs = { ...document.base.inputs }
  const origins: Record<string, string> = {}
  for (const key of Object.keys(inputs)) origins[key] = 'base'
  for (const layer of document.layers) {
    for (const [key, value] of Object.entries(layer.inputs)) {
      inputs[key] = value
      origins[key] = layer.id
    }
  }
  // Resolve the sparse chain before the catalog selects preset-dependent defaults.
  const preset = validatePreset({ type: document.base.type, inputs }, attributes)
  for (const key of Object.keys(preset.inputs)) origins[key] ??= 'default'
  return { document, preset, origins, diagnostics }
}

/** Validate a single ordered chain. The source is an inert snapshot, never an implicit parent. */
export function resolveInstance(document: unknown, attributes?: readonly string[]): ResolvedInstance {
  if (
    attributes !== undefined &&
    (!Array.isArray(attributes) || !attributes.every(a => typeof a === 'string'))
  ) {
    throw new MaterialError(
      'INVALID_ATTRIBUTES',
      '/geometry/attributes',
      attributes,
      'string[]',
      'Provide an array of geometry attribute names.',
    )
  }
  const raw = record(copyJSON(document), '', ['format', 'base', 'layers', 'source'])
  if (raw.format !== INSTANCE_FORMAT) {
    throw new MaterialError(
      'INVALID_INSTANCE_FORMAT',
      '/format',
      raw.format,
      INSTANCE_FORMAT,
      'Use a supported material instance format.',
    )
  }
  const parent = record(raw.base, '/base', ['type', 'inputs'])
  const entry = entryAt(parent.type, '/base/type')
  const base = { type: entry.id, inputs: inputsAt(parent.inputs, entry.parameters, '/base/inputs') }
  if (!Array.isArray(raw.layers))
    throw new MaterialError(
      'INVALID_LAYERS',
      '/layers',
      raw.layers,
      'array',
      'List layers from parent to child. An empty array is valid.',
    )
  const ids = new Set(['default', 'base'])
  const layers = raw.layers.map((item, i) => {
    const path = '/layers/' + i
    const { id, inputs } = record(item, path, ['id', 'inputs'])
    if (typeof id !== 'string' || !id.trim() || id.trim() !== id || ids.has(id)) {
      throw new MaterialError(
        'INVALID_LAYER_ID',
        path + '/id',
        id,
        'unique string',
        'Use unique layer names without leading or trailing whitespace. The names default and base are reserved.',
      )
    }
    ids.add(id)
    return { id, inputs: inputsAt(inputs, entry.parameters, path + '/inputs') }
  })
  const result: InstanceDocument = { format: INSTANCE_FORMAT, base, layers }
  if (!Object.hasOwn(raw, 'source')) return finish(result, [], attributes)
  result.source = readSource(raw.source)
  const { diagnostics } = inspectSource(entry, result.source, base.inputs)
  return finish(result, diagnostics, attributes)
}

/** Import parameter JSON only. No binary assets, URLs, or parent paths are loaded. */
export function importInstance(request: unknown): ResolvedInstance {
  const raw = record(copyJSON(request), '', ['target', 'source'])
  const entry = entryAt(raw.target, '/target')
  const source = readSource(raw.source)
  const { inputs, diagnostics } = inspectSource(entry, source)
  return finish(
    {
      format: INSTANCE_FORMAT,
      base: { type: entry.id, inputs },
      layers: [{ id: 'local', inputs: {} }],
      source,
    },
    diagnostics,
  )
}
