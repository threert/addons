import { check, child } from '../error.ts'
import { freeze, snapshot } from '../source.ts'
import { fields, integer, type SnapshotValue } from './json.ts'

export interface ComparisonOptions {
  /** Numeric fields match if either tolerance is met. Defaults are exact. */
  readonly absolute?: number
  readonly relative?: number
  /** Maximum detailed differences to return. The count always includes every difference. */
  readonly limit?: number
}

export interface FieldDifference {
  readonly pointer: string
  readonly field: string
  readonly change: 'added' | 'removed' | 'changed'
  readonly expected?: SnapshotValue
  readonly actual?: SnapshotValue
  readonly absolute?: number
  readonly relative?: number
}

export interface SnapshotComparison {
  readonly equal: boolean
  readonly count: number
  readonly truncated: boolean
  readonly differences: readonly FieldDifference[]
}

/** Compare JSON values without depending on object insertion order. Arrays
 * preserve draw and event order. A missing key is distinct from null. */
export function compareSnapshots(
  expected: unknown,
  actual: unknown,
  options: ComparisonOptions = {},
): SnapshotComparison {
  fields(options, '/compare', ['absolute', 'relative', 'limit'])
  const { absolute = 0, relative = 0, limit = 64 } = options
  for (const [key, tolerance] of Object.entries({ absolute, relative }))
    check(
      Number.isFinite(tolerance) && tolerance >= 0,
      child('/compare', key),
      'expected a finite nonnegative tolerance',
    )
  integer(limit, '/compare/limit', 1, 65536)
  const values = snapshot({ expected, actual })
  const differences: FieldDifference[] = []
  let count = 0
  function visit(a: unknown, b: unknown, pointer: string, field: string) {
    if (a === b) return
    let errors: Pick<FieldDifference, 'absolute' | 'relative'> = {}
    if (typeof a === 'number' && typeof b === 'number') {
      const delta = Math.abs(a - b),
        scale = Math.max(Math.abs(a), Math.abs(b))
      // Divide first for opposite-signed numbers near Number.MAX_VALUE.
      const ratio = Number.isFinite(delta) ? delta / scale : Math.abs(a / scale - b / scale)
      if (delta <= absolute || ratio <= relative) return
      errors = Number.isFinite(delta) ? { absolute: delta, relative: ratio } : { relative: ratio }
    } else if (
      a &&
      b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.max(a.length, b.length); i++)
          visit(a[i], b[i], child(pointer, i), field + '[' + i + ']')
      } else {
        for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
          visit(
            Object.hasOwn(a, k) ? Reflect.get(a, k) : undefined,
            Object.hasOwn(b, k) ? Reflect.get(b, k) : undefined,
            child(pointer, k),
            k,
          )
        }
      }
      return
    }
    count++
    if (count <= limit)
      differences.push({
        pointer,
        field,
        change: a === undefined ? 'added' : b === undefined ? 'removed' : 'changed',
        ...(a !== undefined && { expected: a as SnapshotValue }),
        ...(b !== undefined && { actual: b as SnapshotValue }),
        ...errors,
      })
  }
  visit(values.expected, values.actual, '', '$')
  return freeze({ equal: count === 0, count, truncated: count > limit, differences })
}
