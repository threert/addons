import type { QualityCounters, QualityKind } from './kinds.ts'

type Key = string | number
interface Share {
  key: Key
  distance: number
  upper: number
  want: number
  grant: number
}
interface Job extends Share {
  key: string
  kind: QualityKind
  group: Key
  priority: number
  primary: boolean
  refine?: () => number
  rank?: number
}
interface Group extends Share {
  start: number
  end: number
}

function keyOrder(a: Key, b: Key) {
  if (a === b) return 0
  if (typeof a !== typeof b) return typeof a === 'number' ? -1 : 1
  return a < b ? -1 : 1
}
function byDistance(a: Share, b: Share) {
  return a.distance - b.distance || keyOrder(a.key, b.key)
}
function byKey(a: Share, b: Share) {
  return keyOrder(a.key, b.key)
}

// In the selected prefix, the root is the least certain winner (greatest
// upper bound). In the remaining suffix it is the nearest possible rival.
function before(a: Share, b: Share, selected: boolean) {
  return selected ? (a.upper - b.upper || byKey(a, b)) > 0 : byDistance(a, b) < 0
}
function sift(rows: (Job | Group)[], start: number, end: number, i: number) {
  const item = rows[i],
    selected = start === 0
  for (;;) {
    let child = 2 * i - start + 1
    if (child >= end) break
    if (child + 1 < end && before(rows[child + 1], rows[child], selected)) child++
    if (!before(rows[child], item, selected)) break
    rows[i] = rows[child]
    i = child
  }
  rows[i] = item
}

export function exactDistance(lower: number, upper: number, refine: () => number) {
  const distance = refine()
  if (
    !Number.isFinite(distance) ||
    distance < 0 ||
    lower - distance > 1e-9 * Math.max(1, lower) ||
    distance - upper > 1e-9 * Math.max(1, upper)
  )
    throw new RangeError('Distance refinement outside its bounds')
  return distance
}
function byTier(a: Job, b: Job) {
  return (
    keyOrder(a.kind, b.kind) ||
    Number(b.primary) - Number(a.primary) ||
    b.priority - a.priority ||
    keyOrder(a.group, b.group) ||
    byDistance(a, b)
  )
}

// Max-min fair integer allocation. Find the highest common water level whose
// capped sum fits, then give at most one extra to each unsatisfied claimant.
// Rows arrive ordered by nearest distance and stable key. Work is bounded by
// O(rows log budget), independent of the number of simulated particles.
export function distribute(
  rows: Pick<Share, 'want' | 'grant'>[],
  start: number,
  end: number,
  budget: number,
) {
  if (end === start + 1) {
    rows[start].grant = Math.min(budget, rows[start].want)
    return 0
  }
  let low = Math.floor(budget / (end - start)),
    high = budget + 1
  while (low + 1 < high) {
    const mid = low + Math.floor((high - low) / 2)
    let needed = 0
    for (let i = start; i < end && needed <= budget; i++) needed += Math.min(mid, rows[i].want)
    if (needed <= budget) low = mid
    else high = mid
  }
  let left = budget
  for (let i = start; i < end; i++) {
    const row = rows[i]
    row.grant = Math.min(row.want, low)
    left -= row.grant
  }
  return left
}

function job(): Job {
  return {
    key: '',
    kind: 'particles',
    group: '',
    priority: 0,
    primary: false,
    distance: 0,
    upper: 0,
    want: 0,
    grant: 0,
  }
}
function group(): Group {
  return { key: '', start: 0, end: 0, distance: 0, upper: 0, want: 0, grant: 0 }
}

/** Stable play fairness first, then fair allocation among that play's layers. */
export class Allocator {
  private readonly pool: Job[] = []
  private readonly groupPool: Group[] = []
  private readonly jobs: Job[] = []
  private readonly groups: Group[] = []
  private readonly finalists: (Job | Group)[] = []
  private lazy = false
  refinements = 0
  get capacity() {
    return this.pool.length
  }
  get groupCapacity() {
    return this.groupPool.length
  }

  reserve(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError('Invalid request capacity')
    while (this.pool.length < n) this.pool.push(job())
    while (this.groupPool.length < n) this.groupPool.push(group())
  }

  add(
    id: string,
    kind: QualityKind,
    play: Key,
    priority: number,
    primary: boolean,
    distance: number,
    want: number,
    upper: number,
    refine?: () => number,
    rank?: number,
  ) {
    const index = this.jobs.length
    const j = this.pool[index] ?? (this.pool[index] = job())
    j.key = id
    j.kind = kind
    j.group = play
    j.priority = priority
    j.primary = primary
    j.distance = distance
    j.upper = upper
    j.refine = refine
    j.rank = rank
    if (refine) this.lazy = true
    j.want = want
    j.grant = want
    this.jobs.push(j)
  }

  private exact(job: Job) {
    if (job.refine) {
      job.distance = job.upper = exactDistance(job.distance, job.upper, job.refine)
      job.refine = undefined
      this.refinements++
    }
    return job.distance
  }

  private refine(row: Job | Group) {
    if ('start' in row) {
      let nearest = row.upper
      // Layers begin ordered by their original lower bound. Stop as soon as
      // none of the remaining layers can improve the current minimum.
      for (let i = row.start; i < row.end && this.jobs[i].distance < nearest; i++) {
        const job = this.jobs[i]
        if (job.rank === undefined) nearest = Math.min(nearest, this.exact(job))
      }
      row.distance = row.upper = nearest
    } else this.exact(row)
  }

  private share(rows: (Job | Group)[], start: number, end: number, budget: number, stable = false) {
    let left = distribute(rows, start, end, budget)
    if (!left) return
    if (!stable && !this.lazy) {
      for (let i = start; i < end && left; i++) {
        const row = rows[i]
        if (row.grant < row.want) {
          row.grant++
          left--
        }
      }
      return
    }
    const active = this.finalists
    for (let i = start; i < end; i++) if (rows[i].grant < rows[i].want) active.push(rows[i])
    // Within one play, tie detail layers by their stable key. This avoids
    // moving a discretionary particle between layers as their orbits cross.
    if (stable) {
      active.sort(byKey)
      for (let i = 0; i < left; i++) active[i].grant++
      active.length = 0
      return
    }
    // Maintain two heaps around the final slot. The initial lower-bound sort
    // already orders the suffix. Refinement can only decrease a winner's
    // upper bound or increase a rival's lower bound. Each job is sampled at
    // most once, with O(log n) heap maintenance. Exact swaps are permanent.
    active.sort(byDistance)
    for (let i = Math.floor(left / 2) - 1; i >= 0; i--) sift(active, 0, left, i)
    const n = active.length
    for (;;) {
      const winner = active[0],
        rival = active[left]
      if (winner.upper < rival.distance || (winner.upper === rival.distance && byKey(winner, rival) <= 0))
        break
      if (winner.distance < winner.upper && (2 * left <= n || rival.distance === rival.upper)) {
        this.refine(winner)
        sift(active, 0, left, 0)
      } else if (rival.distance < rival.upper) {
        this.refine(rival)
        sift(active, left, n, left)
      } else {
        active[0] = rival
        active[left] = winner
        sift(active, 0, left, 0)
        sift(active, left, n, left)
      }
    }
    for (let i = 0; i < left; i++) active[i].grant++
    active.length = 0
  }

  private split(start: number, end: number, budget: number) {
    const { jobs, groups, groupPool } = this
    groups.length = 0
    for (let i = start; i < end; ) {
      const ix = groups.length
      const g = groupPool[ix] ?? (groupPool[ix] = group())
      g.start = i
      g.key = jobs[i].group
      g.distance = Infinity
      g.upper = Infinity
      g.want = 0
      while (i < end && jobs[i].group === g.key) {
        const j = jobs[i++]
        // A supplied emission anchor ranks the root play only. Within a
        // primary play the closest contributing layer still wins ties.
        g.distance = Math.min(g.distance, j.rank ?? j.distance)
        g.upper = Math.min(g.upper, j.rank ?? j.upper)
        g.want += j.want
      }
      g.end = i
      groups.push(g)
    }
    groups.sort(byDistance)
    this.share(groups, 0, groups.length, budget)
    const stable = jobs[start].kind === 'particles' && !jobs[start].primary
    for (const g of groups) {
      if (g.grant < g.want) this.share(jobs, g.start, g.end, g.grant, stable)
      g.key = ''
    }
  }

  allocate(
    caps: Record<QualityKind, number>,
    stats: Record<QualityKind, QualityCounters>,
    grants: Map<string, number>,
  ) {
    const jobs = this.jobs
    // Most draws fit. Leave their collection order alone and skip all sorting.
    if (jobs.some(j => stats[j.kind].visible - stats[j.kind].thinned > caps[j.kind])) {
      jobs.sort(byTier)
      let remaining = 0
      for (let i = 0; i < jobs.length; ) {
        const first = jobs[i]
        if (i === 0 || first.kind !== jobs[i - 1].kind) remaining = caps[first.kind]
        const start = i
        let demand = 0
        do {
          demand += jobs[i++].want
        } while (
          i < jobs.length &&
          jobs[i].kind === first.kind &&
          jobs[i].primary === first.primary &&
          jobs[i].priority === first.priority
        )
        if (remaining === 0) {
          for (let j = start; j < i; j++) jobs[j].grant = 0
        } else if (remaining < demand) this.split(start, i, remaining)
        remaining = Math.max(0, remaining - demand)
      }
    }
    for (const j of jobs) {
      j.refine = undefined
      grants.set(j.key, j.grant)
      const counters = stats[j.kind]
      counters.drawn += j.grant
      if (j.primary) counters.primaryDrawn += j.grant
    }
  }

  clear() {
    for (const j of this.jobs) {
      j.key = ''
      j.group = ''
      j.refine = undefined
    }
    for (const g of this.groups) g.key = ''
    this.lazy = false
    this.refinements = 0
    this.finalists.length = 0
    this.jobs.length = 0
    this.groups.length = 0
  }
  dispose() {
    this.clear()
    this.pool.length = 0
    this.groupPool.length = 0
  }
}
