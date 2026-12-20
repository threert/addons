import { check, child } from '../error.ts'
import { distribute } from './allocate.ts'
import { fields, limits } from './grant.ts'
import { byKind, qualityKinds, type QualityKind, type QualityLimits } from './kinds.ts'
import type { PerformanceLibrary } from './performance.ts'

export const maxClaims = 4096

interface Claim extends PerformanceLibrary {
  priority: number
  budgets: Record<QualityKind, number>
  want: number
  grant: number
}

export function claims(input: readonly PerformanceLibrary[]) {
  check(Array.isArray(input) && input.length <= maxClaims, '/libraries', 'expected up to 4096 libraries')
  const ids = new Set<string>(),
    rows: Claim[] = []
  for (let i = 0; i < input.length; i++) {
    const row: PerformanceLibrary = input[i],
      path = child('/libraries', i)
    fields(row, path, ['id', 'priority', 'demand', 'primary', 'limits'])
    const { id, priority = 0 } = row
    check(typeof id === 'string' && id.length && !ids.has(id), path + '/id', 'expected a unique library name')
    ids.add(id)
    check(Number.isFinite(priority), path + '/priority', 'expected a finite priority')
    const demand = limits(row.demand, path + '/demand')
    const primary = limits(row.primary, path + '/primary')
    const hard = limits(row.limits, path + '/limits')
    if (demand && primary)
      for (const kind of qualityKinds)
        check(
          (primary[kind] ?? 0) <= (demand[kind] ?? 0),
          path + '/primary/' + kind,
          'primary exceeds demand',
        )
    rows.push({ id, priority, demand, primary, limits: hard, budgets: byKind(() => 0), want: 0, grant: 0 })
  }
  return rows.sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// As in the local allocator, service primary before detail, then priority,
// then capped equal shares. Rotate only indivisible remainders amongst the
// unsatisfied libraries. A fixed tie cannot lock out one of N peers forever.
export function split(rows: Claim[], kind: QualityKind, cap: number, frame: number) {
  let left = cap
  for (const primary of [true, false]) {
    for (let start = 0; start < rows.length && left; ) {
      let end = start,
        demand = 0
      do {
        const row = rows[end++]
        const total = Math.min(cap, row.limits?.[kind] ?? cap, row.demand ? (row.demand[kind] ?? 0) : cap)
        const first = row.primary ? Math.min(total, row.primary[kind] ?? 0) : total
        row.want = primary ? first : total - first
        demand += row.want
      } while (end < rows.length && rows[end].priority === rows[start].priority)
      if (demand <= left) {
        for (let i = start; i < end; i++) rows[i].budgets[kind] += rows[i].want
        left -= demand
      } else {
        const rem = distribute(rows, start, end, left)
        let peers = 0
        for (let i = start; i < end; i++) {
          const row = rows[i]
          row.budgets[kind] += row.grant
          if (row.grant < row.want) peers++
        }
        if (rem) {
          const first = (frame - 1) % peers
          let ix = 0
          for (let i = start; i < end; i++) {
            const row = rows[i]
            if (row.grant < row.want && (ix++ - first + peers) % peers < rem) row.budgets[kind]++
          }
        }
        return cap
      }
      start = end
    }
  }
  return cap - left
}

/** Multiple plays can share one physical renderer. Trim their combined
 * claims locally before allocating across renderers so a saturated renderer
 * cannot reserve another renderer's share. Use the same fairness rules. */
export function capClaims(input: readonly PerformanceLibrary[], hard: QualityLimits, frame: number) {
  if (input.length < 2) return input
  const rows = claims(input)
  for (const kind of qualityKinds) split(rows, kind, hard[kind] ?? Number.MAX_SAFE_INTEGER, frame)
  return rows.map(({ id, priority, budgets, primary }) => ({
    id,
    priority,
    demand: budgets,
    primary: primary && byKind(k => Math.min(primary[k] ?? 0, budgets[k])),
  }))
}
