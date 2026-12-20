import { MaterialError, checked, plain, pointer, type Description } from './parameters.ts'
import type { Preset } from './catalog.ts'

/** Inert JSON from a parameter export. Asset identifiers and texture references are never resolved. */
export interface InstanceSource {
  asset: string
  parent?: string
  parameters: Record<string, unknown>
  textures?: Record<string, unknown>
  [key: string]: unknown
}

export interface InstanceDiagnostic {
  name: string
  path: string
  value: unknown
  status: 'applied' | 'storedOnly' | 'invalid' | 'texture'
  target?: string
  reason: string
  error?: ReturnType<MaterialError['toJSON']>
}

/** Copy only data properties. JSON.stringify would invoke getters/toJSON and discard invalid fields. */
export function copyJSON(raw: unknown, path = '', ancestors = new Set<object>()): unknown {
  if (raw === null || typeof raw === 'boolean' || typeof raw === 'string' || Number.isFinite(raw)) return raw
  const fail = (at: string): never => {
    throw new MaterialError(
      'INVALID_JSON',
      at,
      typeof raw,
      'JSON',
      'Use JSON data without methods, accessors, circular references or nonfinite numbers.',
    )
  }
  if (!Array.isArray(raw) && !plain(raw)) return fail(path)
  if (ancestors.has(raw)) return fail(path)
  ancestors.add(raw)
  const entries: [string, unknown][] = []
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') return fail(path)
    if (Array.isArray(raw) && key === 'length') continue
    const at = path + '/' + pointer(key)
    if (Array.isArray(raw) && String(entries.length) !== key) return fail(path + '/' + entries.length)
    const field = Object.getOwnPropertyDescriptor(raw, key)
    if (!field?.enumerable || !('value' in field)) return fail(at)
    entries.push([key, copyJSON(field.value, at, ancestors)])
  }
  ancestors.delete(raw)
  if (!Array.isArray(raw)) return Object.fromEntries(entries)
  if (entries.length !== raw.length) return fail(path + '/' + entries.length)
  return entries.map(([, value]) => value)
}

export function readSource(raw: unknown): InstanceSource {
  if (!plain(raw))
    throw new MaterialError(
      'INVALID_SOURCE',
      '/source',
      raw,
      'object',
      'Provide an object containing the exported parameters.',
    )
  for (const key of ['asset', 'parent']) {
    if (key === 'parent' && !Object.hasOwn(raw, key)) continue
    const name = raw[key]
    if (typeof name !== 'string' || !name.trim()) {
      throw new MaterialError(
        'INVALID_SOURCE',
        '/source/' + key,
        name,
        'string',
        'Asset names must be nonempty strings.',
      )
    }
  }
  for (const key of ['parameters', 'textures']) {
    if (key === 'textures' && !Object.hasOwn(raw, key)) continue
    if (!plain(raw[key]))
      throw new MaterialError(
        'INVALID_SOURCE',
        '/source/' + key,
        raw[key],
        'object',
        'Provide a JSON object keyed by name.',
      )
  }
  return raw as InstanceSource
}

// Alias only equivalent concepts. A crystal's tint also controls attenuation,
// and an energy field's tint colors emission, so neither accepts BaseColor.
function targetFor(entry: Description, name: string): string | undefined {
  const spec = entry.parameters
  if (Object.hasOwn(spec, name)) return name
  const camel = name.slice(0, 1).toLowerCase() + name.slice(1)
  if (Object.hasOwn(spec, camel)) return camel
  if (
    ['BaseColor', 'baseColor', 'Base Color'].includes(name) &&
    ['RockMaterial@1', 'FabricMaterial@1', 'SkinMaterial@1', 'DissolveMaterial@1'].includes(entry.id) &&
    Object.hasOwn(spec, 'tint')
  )
    return 'tint'
  if (['Roughness', 'roughness'].includes(name) && Object.hasOwn(spec, 'surfaceRoughness'))
    return 'surfaceRoughness'
  if (name === 'IOR' && Object.hasOwn(spec, 'refractiveIndex')) return 'refractiveIndex'
  return undefined
}

function matches(a: unknown, b: unknown) {
  return Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((v, i) => v === b[i])
    : a === b
}

/** On reopen, audit the saved base without writing any source fields back into it. */
export function inspectSource(entry: Description, source: InstanceSource, saved?: Preset['inputs']) {
  const inputs: Preset['inputs'] = {}
  const diagnostics: InstanceDiagnostic[] = []
  const fields = Object.entries(source.parameters).map(([name, value]) => ({
    name,
    value,
    path: '/source/parameters/' + pointer(name),
    target: targetFor(entry, name),
  }))
  const counts = new Map<string, number>()
  for (const { target } of fields) if (target) counts.set(target, (counts.get(target) ?? 0) + 1)
  for (const { name, value, path, target } of fields) {
    const field = { name, path, value }
    if (!target) {
      diagnostics.push({
        ...field,
        status: 'storedOnly',
        reason: 'The target material has no matching parameter. The original value was kept.',
      })
      continue
    }
    const mapping = { ...field, target }
    try {
      const validated = checked(entry.parameters, target, value)
      if (name !== target && Object.hasOwn(source.parameters, target)) {
        diagnostics.push({
          ...mapping,
          status: 'storedOnly',
          reason: 'The canonical parameter takes precedence over its alias.',
        })
      } else if (name !== target && (counts.get(target) ?? 0) > 1) {
        throw new MaterialError(
          'AMBIGUOUS_PARAMETER',
          path,
          value,
          target,
          'Multiple aliases map to the same parameter. Use its canonical name.',
        )
      } else if (saved && (!Object.hasOwn(saved, target) || !matches(saved[target], validated))) {
        diagnostics.push({
          ...mapping,
          status: 'storedOnly',
          reason: 'The value differs from the saved base input. The edit was kept.',
        })
      } else {
        inputs[target] = validated
        diagnostics.push({ ...mapping, status: 'applied', reason: 'Applied to the base inputs.' })
      }
    } catch (error) {
      if (!(error instanceof MaterialError)) throw error
      diagnostics.push({
        ...mapping,
        status: 'invalid',
        reason: error.hint,
        error: { ...error.toJSON(), path },
      })
    }
  }
  for (const [name, value] of Object.entries(source.textures ?? {})) {
    const path = '/source/textures/' + pointer(name)
    if ((typeof value === 'string' && value.trim()) || (plain(value) && Object.keys(value).length)) {
      diagnostics.push({
        name,
        value,
        path,
        status: 'texture',
        reason: 'Stored the texture reference without loading or binding the texture.',
      })
    } else {
      const error = new MaterialError(
        'INVALID_TEXTURE_REFERENCE',
        path,
        value,
        'string | object',
        'Use a nonempty string or descriptor object for the texture reference.',
      )
      diagnostics.push({ name, value, path, status: 'invalid', reason: error.hint, error: error.toJSON() })
    }
  }
  for (const [name, value] of Object.entries(source)) {
    if (!['asset', 'parent', 'parameters', 'textures'].includes(name)) {
      diagnostics.push({
        name,
        value,
        path: '/source/' + pointer(name),
        status: 'storedOnly',
        reason: 'Kept the source metadata.',
      })
    }
  }
  return { inputs, diagnostics }
}
