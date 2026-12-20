import type { PerspectiveCamera } from 'three/webgpu'
import { Visibility, type WorldSphere } from '../webgpu/visibility.ts'
import { Allocator, exactDistance } from './allocate.ts'
import {
  adaptiveBudgets,
  byKind,
  qualityKinds,
  type QualityCounters,
  type QualityKind,
  type QualityLimits,
} from './kinds.ts'
import { captureGrant, type PerformanceGrant } from './grant.ts'
import { reportRequest } from './protected.ts'
export type { WorldSphere } from '../webgpu/visibility.ts'
export {
  adaptiveBudgets,
  qualityKinds,
  type QualityCounters,
  type QualityKind,
  type QualityLimits,
} from './kinds.ts'

export interface RenderQualityOptions {
  quality?: 'full' | 'adaptive'
  /** Shorthand for budgets.particles. A per-kind value takes precedence. */
  budget?: number
  budgets?: QualityLimits
  views?: readonly PerspectiveCamera[]
  performance?: PerformanceGrant
}

export interface QualityRequest {
  /** Stable and unique across this frame's passes. */
  id: string
  kind: QualityKind
  count: number
  /** Use one shared group per play, independent of how many layers it owns. */
  group?: string | number
  priority?: number
  importance?: 'primary' | 'detail'
  /** Omit bounds if a conservative sphere is unavailable. */
  bounds?: WorldSphere
  /** Nearest visible surface in world units, for prefiltered batches. */
  distance?: number
  /** Optional stable distance for indivisible slots between equal-priority
   * plays. Never used for culling, detail thinning or within-play ranking. */
  rankDistance?: number
  /** A deferred request may give a distance interval and an exact evaluator.
   * Executed at most once, only when the grant depends on a closer result. */
  distanceUpper?: number
  refineDistance?: () => number
}

export interface QualityStats extends QualityCounters {
  byKind: Record<QualityKind, QualityCounters>
  performance?: PerformanceGrant
}
export interface QualityRequestStats {
  readonly id: string
  readonly kind: QualityKind
  readonly group: string | number
  readonly priority: number
  readonly importance: 'primary' | 'detail'
  readonly requested: number
  readonly culled: number
  readonly visible: number
  readonly drawn: number
  readonly budgeted: number
  readonly thinned: number
}

function counters(): QualityCounters {
  return {
    requested: 0,
    culled: 0,
    visible: 0,
    drawn: 0,
    budgeted: 0,
    thinned: 0,
    primary: 0,
    primaryDrawn: 0,
  }
}
function emptyStats(): QualityStats {
  return { ...counters(), byKind: byKind(counters) }
}
function detailDivisor(distance: number, scale: number) {
  return distance > 40 * scale ? 4 : distance > 20 * scale ? 2 : 1
}
function count(n: number, label: string) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid ' + label)
  return n
}
function checkKinds(values: QualityLimits | undefined) {
  if (values === undefined) return
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new TypeError('Expected per-kind limits')
  for (const key of Object.keys(values) as QualityKind[]) {
    if (!qualityKinds.includes(key)) throw new RangeError('Unknown budget kind ' + key)
  }
}

/**
 * One gather/resolve per draw. Simulation continues independently of quality.
 * A grant applies only to submitted visible candidates in the current frame.
 */
export class QualityFrame {
  private readonly views = new Visibility()
  private readonly allocator = new Allocator()
  private readonly caps = byKind(() => Infinity)
  private readonly grants = new Map<string, number>()
  private state: 'idle' | 'gathering' | 'resolving' | 'resolved' | 'disposed' = 'idle'
  private policy: 'full' | 'adaptive' = 'full'
  private current = emptyStats()
  private detailScale = 1
  /** Set before begin(). Standalone rejected probes have no request ID. */
  trace = false
  private rows?: QualityRequestStats[]
  get mode() {
    return this.policy
  }
  get refinements() {
    return this.allocator.refinements
  }
  get stats() {
    return this.current
  }
  get resources() {
    return {
      views: this.views.size,
      viewCapacity: this.views.capacity,
      requests: this.grants.size,
      requestCapacity: this.allocator.capacity,
      groupCapacity: this.allocator.groupCapacity,
    }
  }
  limit(kind: QualityKind) {
    return this.caps[kind]
  }

  /** Optional prewarm. Pooled entries only retain primitive keys during a draw. */
  reserve(requests: number, views = 0) {
    if (this.state === 'disposed') throw new Error('Disposed quality frame')
    this.allocator.reserve(count(requests, 'request capacity'))
    this.views.reserve(count(views, 'view capacity'))
  }

  begin(
    views?: readonly PerspectiveCamera[],
    options: RenderQualityOptions = {},
    hardLimits?: QualityLimits,
  ) {
    if (this.state === 'disposed') throw new Error('Disposed quality frame')
    this.state = 'idle'
    this.allocator.clear()
    this.grants.clear()
    this.current = emptyStats()
    this.rows = this.trace ? [] : undefined
    if (options.quality !== undefined && options.quality !== 'full' && options.quality !== 'adaptive')
      throw new RangeError('Unknown quality mode')
    const shorthand = options.budget,
      budgets = options.budgets
    if (shorthand !== undefined) count(shorthand, 'particle budget')
    checkKinds(budgets)
    checkKinds(hardLimits)
    const grant = options.performance === undefined ? undefined : captureGrant(options.performance)
    if (grant) this.current.performance = grant
    this.detailScale = grant?.detailScale ?? 1
    this.policy = options.quality ?? (grant ? 'adaptive' : 'full')
    for (const kind of qualityKinds) {
      const soft = budgets?.[kind],
        hard = hardLimits?.[kind]
      if (soft !== undefined) count(soft, kind + ' budget')
      if (hard !== undefined) count(hard, kind + ' limit')
      const explicit = soft ?? (kind === 'particles' ? shorthand : undefined)
      const budget =
        explicit ?? grant?.budgets[kind] ?? (this.policy === 'adaptive' ? adaptiveBudgets[kind] : Infinity)
      this.caps[kind] = Math.min(budget, hard ?? Infinity, grant?.budgets[kind] ?? Infinity)
    }
    this.views.begin(views ?? options.views ?? [])
    this.state = 'gathering'
  }

  /** Count a rejected candidate, or return its minimum visible surface distance.
   * Submit surviving particles exactly once via request(). */
  probe(kind: QualityKind, x: number, y: number, z: number, radius = 0, units = 1) {
    if (this.state !== 'gathering') throw new Error('Visibility outside quality gather')
    if (kind !== 'particles' && !qualityKinds.includes(kind)) throw new RangeError('Unknown quality kind')
    if (units !== 1) count(units, 'candidate count')
    const d = this.distance(x, y, z, radius)
    if (d === Infinity) this.record(kind, units, true)
    return d
  }

  visible(kind: QualityKind, x: number, y: number, z: number, radius = 0, units = 1) {
    return this.probe(kind, x, y, z, radius, units) !== Infinity
  }

  /** Classifies a whole enclosing sphere without changing counters. A detail
   * population that might cross a thinning boundary still needs fine tests. */
  classify(x: number, y: number, z: number, radius: number, detail = false) {
    if (this.state !== 'gathering') throw new Error('Classification outside quality gather')
    const result = this.views.classify(x, y, z, radius, this.policy === 'adaptive')
    if (detail && result === 'inside' && !this.sameDetailBand(this.lowerDistance, this.upperDistance))
      return 'intersect'
    return result
  }

  get lowerDistance() {
    return this.views.nearDistance
  }
  get upperDistance() {
    return this.views.farDistance
  }
  sameDetailBand(lower: number, upper: number) {
    return (
      this.policy !== 'adaptive' ||
      detailDivisor(lower, this.detailScale) === detailDivisor(upper, this.detailScale)
    )
  }

  /** A known-inside candidate needs no more plane tests for one camera.
   * With multiple eyes, exclude any nearer eye that cannot see this child. */
  measure(x: number, y: number, z: number, radius = 0) {
    return this.views.distance(x, y, z, radius, this.policy === 'adaptive' && this.views.size > 1)
  }

  /** An emission anchor may lie outside every frustum even when a layer
   * intersects one. Its ranking distance is independent of visibility. */
  anchorDistance(x: number, y: number, z: number) {
    return this.views.distance(x, y, z, 0, false)
  }

  /** Minimum camera-to-sphere distance through any participating frustum. */
  distance(x: number, y: number, z: number, radius = 0) {
    return this.views.distance(x, y, z, radius, this.policy === 'adaptive')
  }

  private record(kind: QualityKind, n: number, culled: boolean) {
    const c = this.current.byKind[kind]
    this.current.requested = count(this.current.requested + n, 'total requested count')
    c.requested += n
    if (culled) c.culled += n
    else c.visible += n
  }

  request(input: QualityRequest) {
    if (this.state !== 'gathering') throw new Error('Request outside quality gather')
    const { id, kind, importance = 'primary', priority = 0, group = id, bounds } = input
    const amount = count(input.count, 'request count')
    if (!qualityKinds.includes(kind)) throw new RangeError('Unknown quality kind')
    if (typeof id !== 'string' || !id) throw new TypeError('Missing quality request id')
    if (this.grants.has(id)) throw new Error('Duplicate quality request ' + id)
    if (typeof group !== 'string' && !Number.isSafeInteger(group))
      throw new TypeError('Invalid quality group')
    if (!Number.isFinite(priority)) throw new RangeError('Invalid quality priority')
    if (importance !== 'primary' && importance !== 'detail') throw new RangeError('Invalid importance')
    const range = bounds ? this.views.range(bounds, this.policy === 'adaptive') : 0
    let d = input.distance ?? range
    if (range !== Infinity && (!Number.isFinite(d) || d < 0)) throw new RangeError('Invalid quality distance')
    const primary = importance === 'primary'
    const rank = input.rankDistance
    if (rank !== undefined && (!Number.isFinite(rank) || rank < 0))
      throw new RangeError('Invalid ranking distance')
    const thin = this.policy === 'adaptive' && kind === 'particles' && !primary
    let refine = input.refineDistance,
      upper = d
    if (refine !== undefined && range !== Infinity && amount) {
      if (typeof refine !== 'function') throw new TypeError('Invalid quality distance evaluator')
      upper = input.distanceUpper ?? Number.MAX_VALUE
      if (!Number.isFinite(upper) || upper < d) throw new RangeError('Invalid quality distance bounds')
      if (thin && !this.sameDetailBand(d, upper)) {
        d = upper = exactDistance(d, upper, refine)
        this.allocator.refinements++
      }
      if (d === upper || (rank !== undefined && kind === 'particles' && !primary)) {
        refine = undefined
        upper = d
      }
    }
    this.record(kind, amount, range === Infinity)
    this.grants.set(id, 0)
    const visible = range === Infinity ? 0 : amount
    const eligible = Math.ceil(visible / (thin ? detailDivisor(d, this.detailScale) : 1))
    this.rows?.push({
      id,
      kind,
      group,
      priority,
      importance,
      requested: amount,
      culled: amount - visible,
      visible,
      drawn: 0,
      budgeted: visible,
      thinned: visible - eligible,
    })
    if (!visible) return
    reportRequest(this, group, kind, visible, primary, priority)
    const c = this.current.byKind[kind]
    if (primary) c.primary += amount
    c.thinned += amount - eligible
    this.allocator.add(id, kind, group, priority, primary, d, eligible, upper, refine, rank)
  }

  resolve(): QualityStats {
    if (this.state !== 'gathering') throw new Error('Resolve outside quality gather')
    this.state = 'resolving'
    const result = this.current
    try {
      this.allocator.allocate(this.caps, result.byKind, this.grants)
    } catch (error) {
      // A failed deferred evaluator can close over a complete render pass.
      this.allocator.clear()
      this.grants.clear()
      this.rows = undefined
      this.state = 'idle'
      throw error
    }
    for (const kind of qualityKinds) {
      const c = result.byKind[kind]
      c.budgeted = c.visible - c.drawn
      result.visible += c.visible
      result.drawn += c.drawn
      result.budgeted += c.budgeted
      result.culled += c.culled
      result.thinned += c.thinned
      result.primary += c.primary
      result.primaryDrawn += c.primaryDrawn
      Object.freeze(c)
    }
    Object.freeze(result.byKind)
    this.state = 'resolved'
    return Object.freeze(result)
  }

  grant(id: string) {
    if (this.state !== 'resolved') throw new Error('Resolve quality before reading grants')
    return this.grants.get(id) ?? 0
  }

  /** An independent immutable snapshot. No view, play or evaluator is retained. */
  requests(): readonly QualityRequestStats[] {
    if (this.state !== 'resolved') throw new Error('Resolve quality before reading requests')
    return Object.freeze(
      this.rows?.map(row => {
        const drawn = this.grants.get(row.id)!
        return Object.freeze({ ...row, drawn, budgeted: row.visible - drawn })
      }) ?? [],
    )
  }

  dispose() {
    if (this.state === 'disposed') return
    this.state = 'disposed'
    this.grants.clear()
    this.rows = undefined
    this.views.dispose()
    this.allocator.dispose()
    this.current = emptyStats()
  }
}
