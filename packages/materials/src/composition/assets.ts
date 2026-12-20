import { choice, id, invalid, lookup, names, object, valueTypes } from './checks.ts'
import {
  COMPOSITION_ASSET_FORMAT,
  compositionAssetKinds,
  compositionLimits as limits,
  type CompositionImport,
  type CompositionValueType,
} from './types.ts'

export type Templates = Record<string, Template>
export interface Template {
  path: string
  asset?: string
  kind: CompositionImport['kind']
  inputs: Record<string, CompositionValueType>
  nodes: Record<string, unknown>
  output: unknown
  mask?: unknown
  imports: Record<string, string>
}

function signature(raw: Record<string, unknown>, path: string) {
  const inputs = names(raw.inputs, path + '/inputs')
  const types = Object.fromEntries(
    Object.keys(inputs)
      .sort()
      .map(name => [name, choice(inputs[name], valueTypes, path + '/inputs/' + name)]),
  )
  return { path, inputs: types, nodes: names(raw.nodes, path + '/nodes', limits.nodes), output: raw.output }
}
function imports(raw: unknown, path: string, assets: Templates) {
  if (raw === undefined) return {}
  const declarations = names(raw, path, limits.imports)
  if (!Object.keys(declarations).length) invalid(path, raw, 'nonempty', 'Omit empty asset reference maps.')
  return Object.fromEntries(
    Object.entries(declarations).map(([alias, entry]) => {
      const at = path + '/' + alias
      const ref = object(entry, at, ['asset', 'kind'])
      const key = lookup(assets, id(ref.asset, at + '/asset'), at + '/asset')
      if (ref.kind !== assets[key].kind)
        invalid(at + '/kind', ref.kind, assets[key].kind, 'The asset kind must match the target asset.')
      return [alias, key]
    }),
  )
}

/** Resolve identifiers before traversing any body. An import can refer to a
 * later declaration and cannot see unrelated names from the importing file. */
export function assetTemplates(raw: unknown): Templates {
  const records = names(raw, '/assets')
  const templates: Templates = {}
  for (const [name, source] of Object.entries(records)) {
    const path = '/assets/' + name
    const entry = object(source, path)
    choice(entry.format, [COMPOSITION_ASSET_FORMAT], path + '/format')
    const kind = choice(entry.kind, compositionAssetKinds, path + '/kind')
    object(source, path, [
      'format',
      'kind',
      'inputs',
      'nodes',
      'output',
      'imports',
      ...(kind === 'layer' ? ['mask'] : []),
    ])
    templates[name] = { ...signature(entry, path), asset: name, kind, imports: {}, mask: entry.mask }
  }
  for (const [name, template] of Object.entries(templates)) {
    template.imports = imports(
      object(records[name], template.path).imports,
      template.path + '/imports',
      templates,
    )
  }
  return templates
}
export function templatesFor(raw: Record<string, unknown>, assets: Templates) {
  const imported = imports(raw.imports, '/imports', assets)
  const local = names(raw.functions === undefined ? {} : raw.functions, '/functions', limits.functions)
  const definitions: Templates = Object.fromEntries(
    Object.entries(imported).map(([alias, key]) => [alias, assets[key]]),
  )
  for (const [name, value] of Object.entries(local)) {
    const path = '/functions/' + name
    if (Object.hasOwn(imported, name))
      invalid(path, name, 'distinct names', 'Local functions and import aliases must have distinct names.')
    const entry = object(value, path, ['inputs', 'nodes', 'output'])
    definitions[name] = { ...signature(entry, path), kind: 'function', imports: {} }
  }
  return { definitions, imported, local }
}
export function dependenciesFor(template: Template, assets: Templates): Templates {
  return Object.fromEntries(Object.entries(template.imports).map(([alias, key]) => [alias, assets[key]]))
}
