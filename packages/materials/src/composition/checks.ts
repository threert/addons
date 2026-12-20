import type { FunctionParameter } from '../functions/catalog.ts'
import { scalarUnits, type MaterialPort } from '../material-contract.generated.ts'
import { MaterialError, plain, pointer } from '../parameters.ts'
import type { CompositionParameter, CompositionValueType, Operand } from './types.ts'

export function invalid(path: string, value: unknown, expected: unknown, hint: string): never {
  throw new MaterialError('INVALID_COMPOSITION', path, value, expected, hint)
}
export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
export function object(raw: unknown, path: string, fields?: readonly string[]) {
  if (!plain(raw)) return invalid(path, raw, 'object', 'Expected a plain object.')
  if (fields)
    for (const key of Object.keys(raw))
      if (!fields.includes(key)) {
        invalid(path + '/' + pointer(key), raw[key], fields, 'Unknown property.')
      }
  return raw
}
export function id(raw: unknown, path: string) {
  if (typeof raw !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(raw) || raw in Object.prototype) {
    return invalid(
      path,
      raw,
      'identifier',
      'Names must start with a letter and contain up to 48 ASCII letters, digits, hyphens or underscores.',
    )
  }
  return raw
}
export function names(raw: unknown, path: string, max?: number) {
  const table = object(raw, path)
  if (max && Object.keys(table).length > max)
    invalid(path, Object.keys(table).length, max, 'Too many declarations.')
  for (const key of Object.keys(table)) id(key, path + '/' + pointer(key))
  return table
}
export function lookup<T extends object>(table: T, raw: unknown, path: string): keyof T & string {
  if (typeof raw !== 'string' || !Object.hasOwn(table, raw)) {
    return invalid(path, raw, Object.keys(table), 'The referenced name is undeclared.')
  }
  return raw as keyof T & string
}
export function choice<T extends string>(raw: unknown, values: readonly T[], path: string) {
  if (!values.includes(raw as T)) return invalid(path, raw, values, 'Choose one of the declared values.')
  return raw as T
}
export function used(table: object, seen: ReadonlySet<string> | ReadonlyMap<string, unknown>, path: string) {
  for (const key of Object.keys(table))
    if (!seen.has(key)) {
      invalid(path + '/' + key, key, 'reachable', 'This declaration is not connected to any output.')
    }
}
const maxFloat = 3.4028234663852886e38
function scalar(value: unknown, path: string) {
  if (typeof value !== 'number' || Math.abs(value) > maxFloat || !Number.isFinite(value)) {
    return invalid(path, value, 'float32', 'Provide a finite single-precision number.')
  }
  return value
}
export const valueTypes = ['float', 'vec2', 'vec3', 'vec4'] as const
export function literal(raw: unknown, path: string): Operand {
  if (!Array.isArray(raw)) return { type: 'float', value: scalar(raw, path) }
  if (raw.length < 2 || raw.length > 4)
    invalid(path, raw, valueTypes, 'A vector must have two to four components.')
  const [x, y, z, w] = raw.map((v, i) => scalar(v, path + '/' + i))
  if (raw.length === 2) return { type: 'vec2', value: [x, y] }
  if (raw.length === 3) return { type: 'vec3', value: [x, y, z] }
  return { type: 'vec4', value: [x, y, z, w] }
}
type Bounds = Pick<FunctionParameter, 'min' | 'max' | 'integer'>
export const coverage = { min: 0, max: 1 }
export function expect(op: Operand, path: string, type: CompositionValueType, bounds?: Bounds) {
  if (op.type !== type) invalid(path, op.type, type, 'Expected ' + type + ', received ' + op.type + '.')
  if (bounds) {
    const { min = -maxFloat, max = maxFloat, integer } = bounds
    const values = typeof op.value === 'number' ? [op.value] : Array.isArray(op.value) ? op.value : []
    values.forEach((value, index) => {
      if (value < min || value > max || (integer && !Number.isSafeInteger(value))) {
        invalid(
          path + (values.length > 1 ? '/' + index : ''),
          value,
          bounds,
          'The value is outside the allowed range.',
        )
      }
    })
  }
  return op
}

export type CompositionPorts = Record<string, MaterialPort & { type: CompositionParameter['type'] }>
export function readParameters(raw: unknown = {}) {
  const ports: CompositionPorts = {}
  const parameters = names(raw, '/parameters')
  for (const name of Object.keys(parameters).sort()) {
    const path = '/parameters/' + name
    const entry = object(parameters[name], path)
    const type = choice(entry.type, ['float', 'color', 'vec3', 'vec4'] as const, path + '/type')
    const rgb = type === 'color'
    object(entry, path, rgb ? ['type', 'default'] : ['type', 'default', 'unit', 'min', 'max'])
    const unit = rgb ? 'linear-srgb' : entry.unit
    if (typeof unit !== 'string' || !unit.length)
      invalid(path + '/unit', unit, 'unit', 'The unit must be a nonempty string.')
    if (type === 'float') choice(unit, scalarUnits, path + '/unit')
    const min = rgb ? 0 : scalar(entry.min, path + '/min')
    const max = rgb ? 1 : scalar(entry.max, path + '/max')
    if (max < min) invalid(path + '/max', max, { min }, 'The maximum must be at least the minimum.')
    expect(literal(entry.default, path + '/default'), path + '/default', rgb ? 'vec3' : type, { min, max })
    ports[name] = {
      type,
      unit,
      min,
      max,
      default: entry.default as number | readonly number[],
      stage: 'fragment',
      mode: 'absolute',
      animatable: true,
    }
  }
  return ports
}
