import { check, child } from '../error.ts'
import { record } from '../source.ts'
import { qualityKinds, type QualityBudgets, type QualityLimits } from './kinds.ts'

/** One library's share, consumed once per frame by the host. */
export interface PerformanceGrant {
  readonly library: string
  readonly frame: number
  readonly level: number
  readonly budgets: QualityBudgets
  /** Multiplier for both world-space distance thresholds on detail particles. */
  readonly detailScale: number
}

export function fields(value: unknown, path: string, keys: readonly string[]) {
  record(value, path, keys)
  const proto = Object.getPrototypeOf(value)
  check(proto === null || proto === Object.prototype, path, 'expected a plain object')
}

export function limits(values: QualityLimits | undefined, path: string) {
  if (values === undefined) return
  fields(values, path, qualityKinds)
  const copy: QualityLimits = { ...values }
  for (const [key, n] of Object.entries(copy))
    check(
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
      child(path, key),
      'expected a nonnegative integer',
    )
  return copy
}

export function captureGrant(value: PerformanceGrant): PerformanceGrant {
  const path = '/frame/performance'
  fields(value, path, ['library', 'frame', 'level', 'detailScale', 'budgets'])
  const { library, frame, level, detailScale, budgets } = value
  check(typeof library === 'string' && library.length, path + '/library', 'expected a library name')
  check(Number.isSafeInteger(frame) && frame > 0, path + '/frame', 'expected a positive frame number')
  check(Number.isSafeInteger(level) && level >= 0, path + '/level', 'expected a nonnegative level')
  check(
    Number.isFinite(detailScale) && detailScale > 0 && detailScale <= 1,
    path + '/detailScale',
    'expected a scale in (0,1]',
  )
  const copy = limits(budgets, path + '/budgets')
  check(copy, path + '/budgets', 'expected per-kind budgets')
  for (const kind of qualityKinds)
    check(Object.hasOwn(copy, kind), path + '/budgets/' + kind, 'missing grant')
  return Object.freeze({ library, frame, level, detailScale, budgets: Object.freeze(copy) as QualityBudgets })
}
