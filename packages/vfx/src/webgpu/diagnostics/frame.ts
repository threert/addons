import type * as T from 'three/webgpu'
import type { EffectInstance } from '../../types.ts'
import { byKind } from '../../quality/kinds.ts'
import type { PerformanceSample, PerformanceStats } from '../../quality/performance.ts'
import { detached } from '../../diagnostics/json.ts'
import {
  snapshotFrame,
  snapshotPlay,
  type PlaySnapshot,
  type SnapshotOptions,
} from '../../diagnostics/snapshot.ts'
import type { DrawFrame, RenderPlay } from '../contracts.ts'
import type { DrawStats, VfxRenderer } from '../renderer.ts'
import { visibility } from './visibility.ts'
import { simulationCacheStats } from '../cache/runtime.ts'

export interface DiagnosticContext {
  readonly generation?: number
  readonly dt?: number
  readonly root?: T.Object3D
  readonly views?: ReadonlyMap<string, { readonly handle: EffectInstance }>
}

function batches(graphics: VfxRenderer) {
  return Array.from(graphics.particles.groups, ([key, { batch, count }]) => {
    const { mesh, program, plan } = batch
    const [, run, shape, meshId] = JSON.parse(key)
    const geo = mesh.geometry
    const attributes = Object.fromEntries(
      Object.entries(geo.attributes).map(([name, a]) => [
        name,
        { width: a.itemSize, count: a.count, normalized: a.normalized },
      ]),
    )
    return {
      run: run as number,
      shape: shape as string,
      mesh: shape === 'mesh' ? (meshId as string) : undefined,
      material: program.spec.id,
      family: program.spec.family,
      variant: program.spec.variant,
      renderOrder: mesh.renderOrder,
      instances: count,
      capacity: batch.capacity,
      visible: mesh.visible,
      geometry: { attributes, indices: geo.index?.count ?? 0 },
      // The batch plan decides attributes. Motion and data are shared across
      // outputs and can change per launch, so never infer them from this plan.
      plan: {
        ...plan,
        stages: {
          attributes: plan.stages.attributes,
          geometry: plan.stages.geometry,
          bindings: plan.stages.bindings,
          sort: plan.stages.sort,
        },
      },
      uploadedBytes: batch.uploadedBytes,
      attributeTotals: batch.stats,
    }
  })
}

function hidden(node: T.Object3D) {
  for (let parent: T.Object3D | null = node; parent; parent = parent.parent) if (!parent.visible) return true
  return false
}

export function drawSnapshot(
  sequence: number,
  graphics: VfxRenderer,
  frame: DrawFrame,
  plays: readonly RenderPlay[],
  stats: DrawStats,
  context: DiagnosticContext,
  options: SnapshotOptions,
  masked: (...key: string[]) => boolean,
  elapsed: { producerMs: number; drawMs: number },
) {
  const requests = graphics.quality.requests()
  const rootHidden = hidden(graphics.root) || (!!context.root && hidden(context.root))
  const { issues, layers } = visibility(plays, stats, requests, masked, rootHidden)
  // Scene rasterization is a later operation owned by the host.
  const drawState = rootHidden
    ? ('root-hidden' as const)
    : stats.totalCalls
      ? ('batches-ready' as const)
      : stats.lights
        ? ('lights-only' as const)
        : ('empty' as const)
  const states = plays.map(({ id, program, frame, seed, priority, quaternion, scale }) => {
    const handle = context.views?.get(id)?.handle
    const effect = program.definition.id
    if (handle) {
      const dropped = handle.subEmissions.dropped
      if (dropped)
        issues.push({
          effect,
          play: id,
          count: dropped,
          scope: 'runtime',
          severity: 'warning',
          code: 'event-overflow',
          pointer: '/maxSubEmissions',
          message: 'Particle-triggered events have been dropped during this play.',
          fix: 'Review the sub-emission capacity and event history limits.',
        })
      const data = handle.data?.stats
      if (data?.dropped)
        issues.push({
          effect,
          play: id,
          count: data.dropped,
          scope: 'effect',
          severity: 'warning',
          code: 'data-overflow',
          pointer: '/data/channels',
          message: 'Retained channel messages have been dropped during this play.',
          fix: 'Review channel capacity, lifetime and the selected overflow policy.',
        })
    }
    const state: Pick<PlaySnapshot, 'effect' | 'frame'> & Partial<PlaySnapshot> = handle
      ? snapshotPlay(handle, options)
      : { effect, frame: snapshotFrame(frame, options, program) }
    return { id, seed: seed ?? 0, priority: priority ?? 0, scale: scale ?? 1, quaternion, ...state }
  })
  const effective = byKind(k => {
    const limit = graphics.quality.limit(k)
    return Number.isFinite(limit) ? limit : null
  })
  const { particles, ribbons, trails, windows, totalCalls, quality, outputs } = stats
  const pool = stats.pool && {
    ...stats.pool,
    plans: Array.from(stats.pool.plans, ([program, layers]) => ({
      effect: program.definition.id,
      layers,
    })),
  }
  return detached({
    version: 1 as const,
    kind: 'draw' as const,
    sequence,
    generation: context.generation ?? 0,
    clock: frame.clock,
    step: frame.step,
    dt: context.dt,
    views: frame.views?.length ?? 0,
    elapsed,
    drawState,
    pixels: 'unverified' as const,
    plays: states,
    layers,
    issues,
    stats: {
      outputs,
      particles,
      ribbons,
      trails,
      windows,
      totalCalls,
      quality,
      pool,
      ...(stats.stateless && { stateless: stats.stateless }),
      caches: simulationCacheStats(graphics),
    },
    budgets: { mode: graphics.quality.mode, effective, hard: graphics.limits, requests },
    variants: graphics.variants,
    batches: batches(graphics),
  })
}
export type DrawSnapshot = ReturnType<typeof drawSnapshot> & {
  readonly timing?: PerformanceSample
  readonly performance?: PerformanceStats
}
