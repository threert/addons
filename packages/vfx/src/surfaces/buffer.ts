import { check, child } from '../error.ts'

/** Explicit host memory only. Never try to read or map a GPU resource. */
export function numbers(input: unknown, length: number, path: string, normalized = false): readonly number[] {
  check(
    Array.isArray(input) || input instanceof Float32Array || input instanceof Float64Array,
    path,
    'expected a CPU number array, Float32Array or Float64Array',
  )
  check(input.length === length, path, 'expected ' + length + ' samples')
  const copy = new Array<number>(length)
  for (let i = 0; i < length; i++) {
    const value = input[i]
    if (
      typeof value !== 'number' ||
      !Number.isFinite(Math.fround(value)) ||
      (normalized && (value < 0 || value > 1))
    )
      check(false, child(path, i), normalized ? 'expected a depth in [0,1]' : 'expected a finite float')
    copy[i] = value
  }
  return Object.freeze(copy)
}
