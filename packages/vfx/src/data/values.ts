import { check, child } from '../error.ts'
import { id, record } from '../source.ts'
import type { Value, Vec3 } from '../types.ts'
import type { Channel, DataRow, DataShape, DataType } from './types.ts'

export const dict = <T>(): Record<string, T> => Object.create(null)
export function name(value: unknown, path: string): asserts value is string {
  check(
    typeof value === 'string' && value.length > 0 && value.trim() === value,
    path,
    'expected a nonempty name',
  )
}
export function typeOf(value: unknown, path: string): asserts value is DataType {
  check(value === 'float' || value === 'vec3' || value === 'uint', path, 'expected float, vec3 or uint')
}
export function shape(value: unknown, path: string): asserts value is DataShape {
  record(value, path)
  check(Object.keys(value).length > 0, path, 'expected at least one column')
  for (const [column, type] of Object.entries(value)) {
    const p = child(path, column)
    id(column, p)
    typeOf(type, p)
  }
}
export function scalar(value: unknown, path: string): asserts value is number {
  check(typeof value === 'number' && Number.isFinite(Math.fround(value)), path, 'expected a finite float')
}
export function vector(value: unknown, path: string): asserts value is Vec3 {
  check(Array.isArray(value) && value.length === 3, path, 'expected a vec3')
  for (let i = 0; i < 3; i++)
    if (typeof value[i] !== 'number' || !Number.isFinite(Math.fround(value[i]))) {
      check(false, child(path, i), 'expected a finite float')
    }
}
export function vec(x: number, y: number, z: number): Vec3 {
  return Object.freeze([x, y, z])
}
export function point(value: unknown, path: string): Vec3 {
  vector(value, path)
  return vec(value[0], value[1], value[2])
}
export function validateValue(value: unknown, type: DataType, path: string): asserts value is Value {
  if (type === 'vec3') return vector(value, path)
  scalar(value, path)
  if (type === 'uint')
    check(
      Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
      path,
      'expected an unsigned 32-bit integer',
    )
}
export function typed(value: unknown, type: DataType, path: string): Value {
  validateValue(value, type, path)
  return typeof value === 'number' ? value : vec(value[0], value[1], value[2])
}
export function row(columns: DataShape, input: unknown, path: string): DataRow {
  record(input, path, Object.keys(columns))
  const out = dict<Value>()
  for (const [key, type] of Object.entries(columns)) {
    const p = child(path, key)
    check(Object.hasOwn(input, key), p, 'missing column')
    out[key] = typed(input[key], type, p)
  }
  return Object.freeze(out)
}
export function micros(value: unknown, path: string, positive = false): number {
  const us = typeof value === 'number' ? Math.round(value * 1e6) : NaN
  check(
    typeof value === 'number' && value >= 0 && Number.isSafeInteger(us) && (!positive || us > 0),
    path,
    positive ? 'expected a positive duration in seconds' : 'expected a nonnegative time in seconds',
  )
  return us
}
export function channelDefinition(value: unknown, path: string): Channel {
  record(value, path, ['fields', 'capacity', 'lifetime', 'overflow'])
  const { capacity, fields, lifetime, overflow } = value
  shape(fields, path + '/fields')
  check(
    typeof capacity === 'number' && Number.isSafeInteger(capacity) && capacity > 0,
    path + '/capacity',
    'expected a positive integer',
  )
  const us = micros(lifetime, path + '/lifetime', true)
  check(
    overflow === 'error' || overflow === 'drop-oldest' || overflow === 'drop-newest',
    path + '/overflow',
    'expected error, drop-oldest or drop-newest',
  )
  return { capacity, fields: { ...fields }, lifetime: us / 1e6, overflow }
}
