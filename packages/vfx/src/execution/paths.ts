import { maxCurveKnots } from '../spatial/path.ts'
import type { CompiledEmitter, EffectProgram } from '../types.ts'
import type { ParticlePath } from '../simulation/types.ts'

/** Private handoff from the compiled trajectory to the resident simulator. */
export const trajectory = Symbol('compiled path trajectory')
export const pathColumns = ['baseX', 'baseY', 'baseZ', 'pathPoint', 'pathVelocity'] as const
export interface PoolTrajectory {
  readonly rule: ParticlePath
  readonly kind: 'line' | 'bezier'
  readonly arcLength: boolean
  /** Control polygon and adaptive frame table, in 32-bit words. */
  readonly words: number
  readonly columns: number
}

export function planTrajectory(
  p: EffectProgram,
  layer: CompiledEmitter,
  base: string,
): { trajectory?: PoolTrajectory; issue?: { pointer: string; reason: string } } {
  const rule = layer.simulation?.path
  if (!rule) return {}
  const path = p.definition.paths![rule.id]
  function unsupported(reason: string) {
    return { issue: { pointer: base + '/simulation/path', reason } }
  }
  if (path.kind === 'spline') return unsupported('multi-segment splines require the host trajectory sampler')
  if (
    layer.settings.space === 'world' &&
    [path.from, path.to, ...(path.controls ?? [])].some(v => 'binding' in v)
  )
    return unsupported('world-space launches require a separate snapshot of each moving path')
  // A live path replaces the positional origin. Per-particle launch axes
  // and last reference position/velocity survive compaction and path edits.
  const result: PoolTrajectory = Object.freeze({
    rule,
    kind: path.kind,
    arcLength: !!path.arcLength,
    words: 4 * (path.kind === 'line' ? 4 : 5 + 2 * maxCurveKnots),
    columns: pathColumns.length,
  })
  return { trajectory: result }
}
