import { check, child, fail } from '../error.ts'
import { record } from '../source.ts'

/** Capture limits before an async load. A user budget may tighten any one
 * counter. Never silently skip a misspelt key, negative or fractional count. */
export function captureLimits<K extends string>(
  input: Partial<Record<K, number>> | undefined,
  path: string,
  keys: readonly K[],
) {
  if (input === undefined) return
  record(input, path, keys)
  const proto = Object.getPrototypeOf(input)
  check(proto === null || proto === Object.prototype, path, 'expected a plain object')
  const copy: Partial<Record<K, number>> = {}
  for (const key of keys) {
    if (!Object.hasOwn(input, key)) continue
    const limit = input[key]
    if (limit === undefined) continue
    check(
      typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0,
      child(path, key),
      'expected a nonnegative safe integer',
    )
    copy[key] = limit
  }
  return Object.freeze(copy)
}

export function enforceLimits<K extends string>(
  limits: Readonly<Partial<Record<K, number>>> | undefined,
  path: string,
  values: Readonly<Record<K, number>>,
  detail: (key: K) => string,
) {
  if (!limits) return
  for (const key of Object.keys(limits) as K[]) {
    const bound = limits[key]!,
      value = values[key]
    if (value > bound) fail(child(path, key), `requested ${value} ${key}, budget is ${bound}. ${detail(key)}`)
  }
}
