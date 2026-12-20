import { check, child } from '../error.ts'
import { record } from '../source.ts'

export type SnapshotValue =
  string | number | boolean | null | readonly SnapshotValue[] | { readonly [name: string]: SnapshotValue }

export function fields(value: unknown, path: string, keys?: readonly string[]) {
  record(value, path, keys)
  const proto = Object.getPrototypeOf(value)
  check(proto === null || proto === Object.prototype, path, 'expected a plain object')
}

export function integer(value: number, path: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  check(
    Number.isSafeInteger(value) && value >= min && value <= max,
    path,
    'expected an integer from ' + min + ' to ' + max,
  )
  return value
}

// Reuse only trees that this serializer has already detached and frozen.
// Ordinary Object.freeze is shallow and cannot establish this property.
const portable = new WeakSet<object>()

/** Detach internal records. Optional object keys may be undefined. Numbers, array
 * entries and objects must already have a portable representation. */
export function detached<T>(value: T): T {
  const seen = new Map<object, unknown>()
  function copy(x: unknown, path: string): unknown {
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return x
    if (typeof x === 'number') {
      check(Number.isFinite(x), path, 'expected a finite report value')
      return x === 0 ? 0 : x
    }
    check(typeof x === 'object', path, 'expected JSON report data')
    if (portable.has(x)) return x
    if (seen.has(x)) {
      const prior = seen.get(x)
      check(prior !== undefined, path, 'circular report data')
      return prior
    }
    seen.set(x, undefined)
    let result: object
    if (Array.isArray(x)) result = Array.from(x, (item, i) => copy(item, child(path, i)))
    else {
      fields(x, path)
      result = Object.fromEntries(
        Object.entries(x)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, copy(v, child(path, k))]),
      )
    }
    seen.set(x, Object.freeze(result))
    portable.add(result)
    return result
  }
  return copy(value, '') as T
}
