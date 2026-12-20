import { check, child } from '../../error.ts'
import { fields, integer } from '../../diagnostics/json.ts'
import { limits } from '../../quality/grant.ts'
import { qualityKinds } from '../../quality/kinds.ts'
import type { PerformanceSample, PerformanceStats, PerformanceTimings } from '../../quality/performance.ts'

function durations(t: PerformanceTimings, path: string) {
  for (const key of ['cpuMs', 'gpuMs', 'queueMs'] as const) {
    const n = t[key]
    if (n !== undefined)
      check(Number.isFinite(n) && n >= 0, child(path, key), 'expected nonnegative milliseconds')
  }
}

export function timing(t: PerformanceSample, path = '/timing') {
  fields(t, path, ['frame', 'cpuMs', 'gpuMs', 'queueMs'])
  integer(t.frame, path + '/frame', 1)
  check(
    t.cpuMs !== undefined || t.gpuMs !== undefined || t.queueMs !== undefined,
    path,
    'expected a timing measurement',
  )
  check(
    t.gpuMs === undefined || t.queueMs === undefined,
    path + '/queueMs',
    'use either GPU timestamps or queue latency',
  )
  durations(t, path)
}

export function controller(stats: PerformanceStats) {
  const path = '/performance'
  fields(stats, path, [
    'frame',
    'level',
    'budgets',
    'granted',
    'sample',
    'averages',
    'pressure',
    'bottleneck',
    'decision',
    'cooldown',
    'above',
    'below',
    'accepted',
    'stale',
    'changes',
  ])
  integer(stats.frame, path + '/frame', 1)
  for (const key of ['level', 'cooldown', 'above', 'below', 'accepted', 'stale', 'changes'] as const)
    integer(stats[key], child(path, key), 0)
  for (const key of ['budgets', 'granted'] as const) {
    const at = child(path, key)
    fields(stats[key], at, qualityKinds)
    limits(stats[key], at)
    for (const kind of qualityKinds) check(Object.hasOwn(stats[key], kind), child(at, kind), 'missing budget')
  }
  if (stats.sample !== undefined) timing(stats.sample, path + '/sample')
  fields(stats.averages, path + '/averages', ['cpuMs', 'gpuMs', 'queueMs'])
  durations(stats.averages, path + '/averages')
  check(
    Number.isFinite(stats.pressure) && stats.pressure >= 0,
    path + '/pressure',
    'expected nonnegative pressure',
  )
  check(
    ['hold', 'degrade', 'restore'].includes(stats.decision),
    path + '/decision',
    'unknown performance decision',
  )
  check(
    ['none', 'cpu', 'gpu', 'queue'].includes(stats.bottleneck),
    path + '/bottleneck',
    'unknown bottleneck',
  )
}
