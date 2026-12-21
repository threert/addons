import type { BurstSample, EffectFrame, EffectProgram, FieldSource, Value, Vec3 } from '../types.ts'
import type { PoolPlans } from './pool.ts'
import { eventTiming } from './event-schedule.ts'
import { tableLimits } from '../data/sharing.ts'
import type { PlayPlanes } from '../surfaces/static.ts'
import type { SurfaceRuntime } from '../surfaces/types.ts'

/** The schedule remains attached to the original program. Only the owners
 * which would create particle rows or sample an external surface are split. */
export interface HostPlan {
  readonly program: EffectProgram
  readonly emitters: ReadonlySet<string>
  readonly planes?: ReadonlySet<string>
  /** Maximum signal-driven child tail beyond the last scheduled source. */
  readonly tails: ReadonlyMap<string, number>
  /** Source-first traversal for bounding scheduled streams on drain. */
  readonly scheduledOrder?: readonly string[]
  /** A subscription scan may admit an entire burst on the device. */
  readonly channelTailUs?: number
}
export interface DeviceFrame {
  /** Previously opened streams stop issuing new occurrences at this time. */
  readonly eventStopUs?: number
  readonly planes?: PlayPlanes
  readonly surfaces?: SurfaceRuntime
  /** Present only while accepting new channel bursts. Called after submit. */
  readonly channelDelivery?: () => void
  readonly origin: Vec3
  readonly paths?: EffectFrame['paths']
  readonly bursts: readonly BurstSample[]
  readonly bindings: Readonly<Record<string, Vec3>>
  readonly parameters: Readonly<Record<string, Value>>
  readonly fields: readonly FieldSource[]
}
export interface HostExecution {
  readonly plans: ReadonlyMap<EffectProgram, HostPlan>
  readonly frames: WeakMap<EffectFrame, DeviceFrame>
}

/** A child borrows host geometry from every ancestor declaring that name.
 * Remove the provider only when all local and descendant users of the
 * surface were assigned to a device texture. A sibling can still need CPU
 * geometry, even if the parent has no particle layers of its own. */
export function hostPlans(plans: ReadonlyMap<EffectProgram, PoolPlans>) {
  const result = new Map<EffectProgram, HostPlan>()
  const visited = new Map<EffectProgram, ReadonlySet<string>>()
  function visit(p: EffectProgram): ReadonlySet<string> {
    const known = visited.get(p)
    if (known) return known
    const decisions: PoolPlans = plans.get(p) ?? {}
    const planes = new Set<string>()
    const limits = new Map<string, number>()
    const reserve = (name: string, n: number) => limits.set(name, Math.min(n, limits.get(name) ?? Infinity))
    const emitters = new Set<string>(),
      depth = new Set<string>(),
      required = new Set<string>(),
      channels = new Set<string>()
    // Vertex-only bursts stay on the scheduler's public list. They neither
    // advance a host simulation nor enqueue a birth in the persistent pool.
    const device = new Set<string>()
    for (const [key, plan] of Object.entries(decisions)) {
      if (plan.path !== 'standard') device.add(key)
      if (plan.path === 'pool') {
        emitters.add(key)
        for (const name of plan.channels) channels.add(name)
        for (const table of plan.authoredInputs?.tables ?? [])
          if (!table.rows) reserve(table.name, table.capacity)
        if (plan.depth) depth.add(plan.depth)
        if (plan.skin) depth.add(plan.skin)
        if (plan.sdf) depth.add(plan.sdf)
        if (plan.movingSurface) required.add(plan.movingSurface.surface)
        if (plan.hostPlane) {
          planes.add(plan.hostPlane)
          required.add(plan.hostPlane)
        }
      }
    }
    for (const [key, layer] of Object.entries(p.simulation?.layers ?? {})) {
      if (device.has(key)) continue
      if (layer.contact) required.add(layer.contact.surface)
      if (layer.spawn) required.add(layer.spawn.surface)
    }
    for (const { program } of Object.values(p.parts)) {
      const unused = visit(program)
      const data = result.get(program)?.program.data
      if (data) for (const [name, n] of tableLimits.get(data) ?? []) reserve(name, n)
      for (const [name, surface] of Object.entries(program.surfaces?.definitions ?? {})) {
        if (surface.kind !== 'host') continue
        if (unused.has(name)) depth.add(name)
        else required.add(name)
      }
    }
    for (const name of depth)
      if (required.has(name) || p.surfaces?.definitions[name]?.kind !== 'host') depth.delete(name)
    if (device.size || depth.size || limits.size) {
      const host = hostPlan(p, emitters, depth, channels, device)
      if (limits.size && host.program.data) tableLimits.set(host.program.data, limits)
      let channelTailUs = 0
      for (const key of emitters) {
        const track = decisions[key].channelBurst?.track
        if (track) channelTailUs = Math.max(channelTailUs, p.tracks[track].lifeUs, host.tails.get(key) ?? 0)
      }
      result.set(p, { ...host, ...(channelTailUs && { channelTailUs }), ...(planes.size && { planes }) })
    }
    visited.set(p, depth)
    return depth
  }
  for (const p of plans.keys()) visit(p)
  return result
}

export function hostPlan(
  p: EffectProgram,
  emitters: ReadonlySet<string>,
  depth: ReadonlySet<string>,
  channels: ReadonlySet<string> = new Set(),
  device: ReadonlySet<string> = emitters,
): HostPlan {
  function remaining<T>(items: Readonly<Record<string, T>>, omit: ReadonlySet<string>) {
    return Object.freeze(Object.fromEntries(Object.entries(items).filter(([key]) => !omit.has(key))))
  }
  const layers = p.simulation && remaining(p.simulation.layers, device)
  const simulation =
    p.simulation && layers && Object.keys(layers).length
      ? Object.freeze({ ...p.simulation, layers })
      : undefined
  const data =
    p.data &&
    Object.freeze({
      ...p.data,
      emitters: remaining(p.data.emitters, device),
      channels: remaining(p.data.channels, channels),
    })
  const surfaces = p.surfaces && Object.freeze({ definitions: remaining(p.surfaces.definitions, depth) })
  const program = Object.freeze({ ...p, simulation, data, surfaces })
  const tails = new Map<string, number>()
  let scheduled = false
  function tail(key: string): number {
    const known = tails.get(key)
    if (known !== undefined) return known
    const layer = p.simulation?.layers[key]
    let bound = 0
    // compileSimulation has already proved that listener edges are acyclic.
    for (const signal of [layer?.onBirth, layer?.onDeath, layer?.contact?.signal]) {
      if (!signal) continue
      for (const target of p.listeners[signal] ?? []) {
        const end = Math.max(target.lifeUs, tail(target.rule.layer))
        const own =
          signal === layer?.onDeath || signal === layer?.contact?.signal
            ? p.layers[key].type === 'emitter'
              ? p.layers[key].maxLife * 1e6
              : 0
            : 0
        const timing = eventTiming(p, target)
        if (timing.startUs || timing.periodUs) scheduled = true
        bound = Math.max(bound, Math.round(own) + timing.lastUs + end)
      }
    }
    tails.set(key, bound)
    return bound
  }
  for (const key of emitters) tail(key)
  return {
    program,
    emitters,
    tails,
    ...(scheduled ? { scheduledOrder: Object.freeze([...tails.keys()].reverse()) } : {}),
  }
}
