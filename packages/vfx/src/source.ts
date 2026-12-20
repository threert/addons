import { check, child, fail } from './error.ts'

export type Dict = Record<string, unknown>
export function record(x: unknown, path: string, fields?: readonly string[]): asserts x is Dict {
  check(x !== null && typeof x === 'object' && !Array.isArray(x), path, 'expected an object')
  if (fields) for (const key of Object.keys(x)) check(fields.includes(key), child(path, key), 'unknown field')
}
export function id(x: unknown, path: string): asserts x is string {
  check(typeof x === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(x), path, 'expected an identifier')
}
export function freeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const value of Object.values(v)) freeze(value)
    Object.freeze(v)
  }
  return v
}

/** Take a JSON snapshot without accepting implicit object-to-JSON conversions. */
export function snapshot(source: unknown): Dict {
  let data = source
  if (typeof source === 'string') {
    try {
      data = JSON.parse(source)
    } catch {
      fail('', 'invalid JSON')
    }
  }
  const stack = new Set<object>()
  function visit(v: unknown, path: string, depth: number): unknown {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'number') {
      check(Number.isFinite(v), path, 'expected a finite number')
      return Object.is(v, -0) ? 0 : v
    }
    check(typeof v === 'object', path, 'expected JSON data')
    check(!stack.has(v), path, 'circular data')
    check(depth < 128, path, 'effect nesting is too deep')
    stack.add(v)
    let result: unknown
    if (Array.isArray(v)) {
      const items: unknown[] = []
      for (let i = 0; i < v.length; i++) {
        const p = child(path, i)
        check(Object.hasOwn(v, i), p, 'missing array entry')
        items.push(visit(v[i], p, depth + 1))
      }
      check(Object.keys(v).length === items.length, path, 'unexpected array properties')
      result = items
    } else {
      const proto = Object.getPrototypeOf(v)
      check(proto === null || proto === Object.prototype, path, 'expected a plain object')
      result = Object.fromEntries(
        Object.entries(v).map(([k, value]) => [k, visit(value, child(path, k), depth + 1)]),
      )
    }
    stack.delete(v)
    return result
  }
  record(data, '')
  return visit(data, '', 0) as Dict
}
