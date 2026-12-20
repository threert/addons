import { ticks } from '../../compiler.ts'
import { check, child, fail } from '../../error.ts'
import type { BurstSample, EffectProgram } from '../../types.ts'
import type { PoolPlans } from '../../execution/pool.ts'
import type { DeviceFrame, HostPlan } from '../../execution/host.ts'
import type { QualityFrame } from '../../quality/index.ts'
import { layerRequest } from '../../quality/protected.ts'
import type { DrawFrame, RenderPlay } from '../contracts.ts'
import type { GpuParticleDepthFrame, GpuParticleBurst } from '../pool/types.ts'
import { birth as validateBurst } from '../pool/commands.ts'
import { submitWith, type PoolBatch } from '../pool/submissions.ts'
import { createGpuEventGraph, eventRoutes, type GpuEventGraph } from '../events/index.ts'
import { sortView } from '../sorting/index.ts'
import { projectedView } from '../sorting/pool-view.ts'
import { authored } from './launch.ts'
import { birth, eventTemplate } from './birth.ts'
import { createLayer, type DeviceLayer, type PoolEntry, type SlotSettings } from './layer.ts'

interface Admission {
  start: number
  batch: number
  layer: string
  count: number
  end: number
}
interface Anchor {
  source?: BurstSample
  ended?: Admission[]
  pending?: number
  pose?: ReturnType<DeviceLayer['pose']>
  wakes?: Array<{ admission: Admission; source: BurstSample }>
}
type Pending = {
  layer: DeviceLayer
  stats: PoolEntry
  burst: GpuParticleBurst
  tail: number
  admission: Admission
}
interface Group {
  readonly layers: DeviceLayer[]
  readonly graph?: GpuEventGraph
  readonly signalHz?: readonly number[]
}
type Rows = Map<DeviceLayer, PoolEntry>
type Depth = ReadonlyMap<string, GpuParticleDepthFrame>

/** Integrate existing particles up to each new birth instant. The pool appends
 * births at the end of that dispatch. Subsequent steps therefore see exactly
 * the elapsed time since launch, even when a frame crosses several periods. */
function advance(
  group: Group,
  rows: Rows,
  from: number,
  through: number,
  routeEnd: number,
  queue: Map<number, Pending[]>,
  frame: DeviceFrame,
  depth: Depth,
  anchors: Map<DeviceLayer, Anchor>,
  retryAt?: number,
  batch?: PoolBatch,
) {
  const { layers, graph } = group
  const targets = Array.from(queue.keys()).sort((a, b) => a - b)
  if (targets.at(-1) !== through) targets.push(through)
  const multiple = targets.length > 1
  if (batch) for (const layer of layers) layer.mark(batch, multiple)
  const span = 511 / Math.max(...layers.map(l => l.pool.hz))
  let cursor = from
  function submit(end: number, items: Pending[]) {
    for (const { layer, stats, burst, tail, admission } of items) {
      // Batch numbers of a free emitter increase in launch order and all
      // occurrences share its lifetime bound. Only a completely ended prefix
      // may be reclaimed. Never consume a later batch in an earlier segment.
      const ended = anchors.get(layer)!.ended
      let retireThrough = 0
      while (ended?.length && ended.at(-1)!.end <= end) retireThrough = ended.pop()!.batch
      admission.batch = layer.pool.emit(
        retireThrough ? { ...burst, [authored]: { ...burst[authored]!, retireThrough } } : burst,
      )
      stats.births += burst.count
      routeEnd = Math.max(routeEnd, tail)
    }
    const segment = {
      time: end,
      delta: end === through ? through - from : null,
      eventStopUs: frame.eventStopUs,
    }
    const prepared = layers.map(layer => {
      const { pose, wakes } = anchors.get(layer)!
      const rows = wakes
        ?.filter(({ admission, source }) => admission.batch && source.end > end)
        .map(({ admission, source }) => ({ batch: admission.batch, history: source.history! }))
      return [layer, layer.inputs(frame, depth, segment, pose, rows)] as const
    })
    // The schedule clock has microsecond precision. Round the grid boundary
    // by half a microsecond once, never by accumulating a per-frame epsilon.
    const dt = end - cursor + (cursor === 0 && end > 0 ? 0.5e-6 : 0)
    const output = graph?.update(
      dt,
      Object.fromEntries(prepared.map(([layer, input]) => [layer.key, input.values])),
    )
    for (const [layer, input] of prepared) {
      const values = batch ? { ...input.values, [submitWith]: batch } : input.values
      const job = output?.pools[layer.key] ?? layer.pool.update(dt, values)
      if (batch && !multiple) batch.onCommit(input.commit)
      else input.commit()
      // Only an actual presentation time can create a trail sample. If a
      // failed frame forced a reset, recover a previously drawn boundary.
      layer.submitted(
        rows.get(layer)!,
        job,
        input.space,
        end === through || end === retryAt ? { time: end, advanced: end > from } : undefined,
      )
    }
    cursor = end
  }
  // Birth-only edges are already split at each launch. A contact or death
  // can fire at any tick. Give downstream pools every remaining integration
  // step, even when a whole source lifetime was crossed in one update.
  function boundary(end: number) {
    let next = Math.min(end, cursor + span)
    if (group.signalHz && cursor < routeEnd) {
      for (const hz of group.signalHz) {
        const tick = Math.floor((cursor + 0.5e-6) * hz + 1e-8) + 1
        // A slower source can cross just one boundary while a faster child
        // still has many steps left. Merge only the same microsecond instant.
        if (tick / hz < end - 0.5e-6) next = Math.min(next, tick / hz)
      }
    }
    return next
  }
  for (const end of targets) {
    for (let next = boundary(end); next < end; next = boundary(end)) submit(next, [])
    submit(end, queue.get(end) ?? [])
  }
}

function attemptAll(items: Iterable<DeviceLayer>, fn: (item: DeviceLayer) => void) {
  const errors: unknown[] = []
  for (const layer of items)
    try {
      fn(layer)
    } catch (error) {
      errors.push(error)
    }
  if (errors.length) throw new AggregateError(errors, 'Failed to release particle layers')
}

export async function createSlot(
  program: EffectProgram,
  plans: PoolPlans,
  host: HostPlan,
  config: SlotSettings,
) {
  const layers = new Map<string, DeviceLayer>(),
    groups: Group[] = []
  let graph: GpuEventGraph | undefined
  let time = 0,
    initial = true,
    routeEnd = 0
  let retryAt: number | undefined
  let prior = new Map<string, Admission>()
  let active: { play: RenderPlay; frame: DeviceFrame } | undefined
  function dispose() {
    active = undefined
    prior.clear()
    try {
      graph?.dispose()
    } finally {
      attemptAll(layers.values(), layer => layer.dispose())
    }
  }
  function reset() {
    time = routeEnd = 0
    retryAt = undefined
    initial = true
    active = undefined
    prior.clear()
    attemptAll(layers.values(), layer => layer.reset())
  }
  try {
    const linked: DeviceLayer[] = []
    const groupOf = new Map<DeviceLayer, Group>()
    const keys = [...host.emitters]
    // At most eight slots are already preparing in parallel. Keep at most
    // eight outstanding layer jobs per bank and serialize registry owners.
    const slots = plans[keys[0]]?.slots ?? 1
    const width = config.options.gpuChannels ? 1 : Math.max(1, Math.floor(8 / Math.max(1, slots)))
    for (let i = 0; i < keys.length; i += width) {
      config.signal.throwIfAborted()
      const jobs: Promise<DeviceLayer>[] = []
      for (const key of keys.slice(i, i + width)) {
        jobs.push(
          createLayer(
            program,
            key,
            plans[key],
            config,
            () => {
              check(active, '/channelBursts', 'subscription requires an active play')
              return active
            },
            jobs.at(-1),
          ),
        )
      }
      const results = await Promise.allSettled(jobs)
      // Register every success for disposal before propagating any failure.
      for (const result of results)
        if (result.status === 'fulfilled') {
          const layer = result.value
          layers.set(layer.key, layer)
          if (layer.plan.eventCapacity || layer.plan.routes) linked.push(layer)
          else groups.push({ layers: [layer] })
        }
      const failed = results.find(r => r.status === 'rejected')
      if (failed) throw failed.reason
    }
    if (linked.length) {
      const routes = eventRoutes(program, track => {
        check(active, '/events', 'event delivery requires an active play')
        return eventTemplate(active.play, active.frame, layers.get(track.rule.layer)!.layer, track)
      })
      if (routes.length)
        graph = await createGpuEventGraph({
          eventScheduleCapacity: config.options.pool?.eventScheduleCapacity,
          pools: Object.fromEntries(linked.map(l => [l.key, l.pool])),
          routes,
        })
      const signalHz = Array.from(
        new Set(
          routes.filter(route => route.kind !== 'birth').map(route => layers.get(route.source)!.plan.hz),
        ),
      )
      groups.push({ layers: linked, graph, signalHz })
    }
    for (const group of groups) for (const layer of group.layers) groupOf.set(layer, group)
    function prepare(
      play: RenderPlay,
      frame: DeviceFrame,
      view: DrawFrame,
      quality: QualityFrame,
      depth: Depth,
    ) {
      const next = new Map<string, Admission>(),
        rows: Rows = new Map(),
        ids = new Map<DeviceLayer, string>()
      const anchors = new Map<DeviceLayer, Anchor>()
      const enabled = new Map<DeviceLayer, Set<string>>()
      const sortCamera = view.sortCamera ?? view.views?.[0]
      const queues = new Map<Group, Map<number, Pending[]>>()
      const nearest = new Map<DeviceLayer, number>()
      // Device subscribers can trigger a descendant on any epoch. Reserve
      // descendants even when no ordinary host burst is currently alive.
      let through = linked.some(layer => layer.plan.channelBurst) ? Infinity : routeEnd
      for (const group of groups) queues.set(group, new Map())
      for (const layer of layers.values()) {
        check(!layer.pool.disposed, '/pool/device', 'particle pool is no longer live')
        rows.set(layer, layer.entry(play))
        anchors.set(layer, {})
      }
      const now = play.frame.time
      check(now >= time, '/frame/time', 'cannot rewind a persistent particle pool')
      for (const layer of layers.values())
        check(
          (now + 0.5e-6) * layer.pool.hz < 2 ** 32,
          '/frame/time',
          'particle simulation exceeds the unsigned tick clock',
        )
      function schedule(b: BurstSample) {
        const layer = layers.get(b.layer)!
        const stats = rows.get(layer)!
        const anchor = anchors.get(layer)!,
          last = prior.get(b.id)
        const admission =
          last?.start === b.start
            ? last
            : { start: b.start, batch: 0, layer: b.layer, count: b.count, end: b.end }
        next.set(b.id, admission)
        anchor.source ??= b
        if (b.history) (anchor.wakes ??= []).push({ admission, source: b })
        if (now < b.end) {
          stats.requested += b.count
          nearest.set(layer, Math.min(nearest.get(layer) ?? Infinity, quality.anchorDistance(...b.position)))
        }
        if (admission.batch) return
        const tail = host.tails.get(b.layer)
        const until = tail ? b.start + tail / 1e6 : 0
        through = Math.max(through, until)
        const burst = birth(play, layer.layer, b)
        validateBurst(burst, 1, child('/timeline', b.track))
        const queue = queues.get(groupOf.get(layer)!)!
        const at = Math.max(b.start, time)
        let batch = queue.get(at)
        if (!batch) queue.set(at, (batch = []))
        batch.push({ layer, stats, burst, tail: until, admission })
      }
      for (const b of frame.bursts) schedule(b)
      // Presentation may retire a burst before the next committed pool step.
      // Its rows still occupy the front of the indirect draw until compaction.
      // Keep their physical slots in the quality budget for that interval.
      const nowUs = ticks(now)
      for (const [id, admission] of prior) {
        if (next.has(id) || admission.end > now) continue
        const layer = layers.get(admission.layer)!
        if (!layer.presentation) continue
        const anchor = anchors.get(layer)!
        const hz = layer.plan.hz
        const tick = Math.floor((nowUs * hz + hz / 2) / 1e6)
        if (ticks(admission.end) * hz > tick * 1e6) {
          anchor.pending = (anchor.pending ?? 0) + admission.count
          next.set(id, admission)
        }
        // Check capacity at each launch, even when the final frame crosses
        // the next grid point after a replacement has already been emitted.
        if (queues.get(groupOf.get(layer)!)!.size) (anchor.ended ??= []).push(admission)
      }
      for (const [layer, row] of rows) {
        const { plan, key } = layer
        const anchor = anchors.get(layer)!
        anchor.pose = layer.pose(play, frame, anchor.source)
        function overflow(required: number): never {
          fail(
            child('/layers', key),
            program.definition.id +
              ' requires ' +
              required +
              ' concurrent particles, reserved ' +
              plan.capacity +
              '. Check /pool/maxActivations against overlapping bursts.',
          )
        }
        if (row.requested > plan.capacity) overflow(row.requested)
        if (anchor.ended) {
          const ended = anchor.ended
          const previous = ended.reduce((n, a) => n + a.count, 0)
          if (previous + row.requested <= plan.capacity) anchor.ended = undefined
          else {
            // Every occurrence of this free layer shares one lifetime bound.
            // Sweep backwards from the final count to detect overlaps that
            // begin and end inside a single host update, before submitting.
            ended.sort((a, b) => b.batch - a.batch)
            const queue = queues.get(groupOf.get(layer)!)!
            let demand = row.requested,
              index = 0
            for (const at of [...queue.keys()].sort((a, b) => b - a)) {
              while (index < ended.length && ended[index].end > at) demand += ended[index++].count
              if (demand > plan.capacity) overflow(demand)
              for (const pending of queue.get(at)!) if (pending.layer === layer) demand -= pending.burst.count
            }
          }
        }
        if (row.requested && anchor.pending)
          row.requested = Math.min(plan.capacity, row.requested + anchor.pending)
        if (plan.channelBurst || (plan.routes && through > now)) row.requested = plan.capacity
        const mask = new Set<string>()
        enabled.set(layer, mask)
        if (!row.requested || view.visible?.(play.id, key) === false) continue
        for (const { name, output } of layer.views) {
          if (output.visible === false || view.outputVisible?.(play.id, key, name) === false) continue
          if (plan.outputs[name].selection?.by === 'projectedSize') projectedView(sortCamera)
          else if (output.sort && output.sort.by !== 'attribute') sortView(sortCamera)
          mask.add(name)
        }
        if (!mask.size) continue
        const id = 'pool/' + play.id.length + ':' + play.id + '/' + key
        ids.set(layer, id)
        quality.request(
          layerRequest(quality, play.id, key, {
            id,
            kind: 'particles',
            count: row.requested,
            group: play.qualityGroup ?? play.id,
            priority: play.priority,
            distance: nearest.get(layer) ?? 0,
            importance: layer.layer.settings.importance ?? (row.requested === 1 ? 'primary' : 'detail'),
          }),
        )
      }
      // Preserve the durable time-zero launch of a fresh play. Mixed
      // schedules instead stage all of a pool's launch controls together.
      const startsAtZero =
        initial &&
        !prior.size &&
        time === 0 &&
        now > 0 &&
        next.size > 0 &&
        [...queues.values()].every(q => !q.size || (q.size === 1 && q.has(0)))
      function batchWidth() {
        if (graph || retryAt !== undefined) return 0
        let width = 0
        for (const [group, queue] of queues) {
          const segments = startsAtZero ? 1 : queue.size + Number(!queue.has(now))
          let emissions = 0
          if (segments > 1) for (const items of queue.values()) emissions += items.length
          for (const layer of group.layers) {
            const n = layer.batchWidth(segments, emissions)
            if (!n || now > time + 511 / layer.pool.hz) return 0
            width += n
          }
        }
        return width
      }
      function launch(batch: PoolBatch) {
        active = { play, frame }
        try {
          for (const [group, queue] of queues) {
            if (!queue.size) continue
            advance(group, rows, 0, 0, routeEnd, queue, frame, depth, anchors, undefined, batch)
          }
          batch.onCommit(() => {
            // Only the initial launch is durable. If presentation fails,
            // retry from time zero without emitting these particles twice.
            prior = next
            routeEnd = through
            for (const queue of queues.values()) queue.clear()
          })
        } finally {
          active = undefined
        }
      }
      function publish() {
        time = now
        retryAt = undefined
        prior = next
        initial = false
        routeEnd = through
      }
      function run(batch?: PoolBatch) {
        active = { play, frame }
        try {
          for (const layer of layers.values()) layer.bind(frame.parameters, now, view.step, initial, batch)
          for (const group of groups)
            advance(
              group,
              rows,
              time,
              now,
              routeEnd,
              queues.get(group)!,
              frame,
              depth,
              anchors,
              retryAt,
              batch,
            )
          for (const [layer, row] of rows) {
            const grant = ids.has(layer) ? quality.grant(ids.get(layer)!) : 0
            layer.draw(row, grant, enabled.get(layer)!, sortCamera, batch)
          }
          if (batch) batch.onCommit(publish)
          else publish()
          return [...rows.values()]
        } catch (error) {
          if (batch) throw error // The shared encoder owns cancellation of all its pending slots.
          // Do not leave a partially queued command or a stale indirect draw
          // for the next play to inherit after a rejected provider or submit.
          const presented = initial ? retryAt : time
          try {
            reset()
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], 'Failed to reset a rejected pool frame')
          }
          retryAt = presented
          throw error
        } finally {
          active = undefined
        }
      }
      const width = batchWidth()
      return { width, launch: width && startsAtZero ? launch : undefined, run }
    }
    function checkpoint() {
      const at = time,
        captured = initial,
        until = routeEnd,
        seen = new Map(prior)
      const layersAt = [...layers.values()].map(layer => layer.checkpoint())
      const state = {
        time,
        initial,
        retryAt,
        routeEnd: Number.isFinite(routeEnd) ? routeEnd : 'open',
        prior: [...seen].map(([key, value]) => [key, { ...value }]),
        layers: layersAt.map(layer => layer.state),
      }
      return {
        time: at,
        state,
        restore() {
          time = at
          retryAt = state.retryAt
          initial = captured
          routeEnd = until
          prior = new Map(seen)
          for (const layer of layersAt) layer.restore()
        },
      }
    }
    return { index: config.index, layers, prepare, checkpoint, reset, dispose }
  } catch (error) {
    try {
      dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Failed to retire a partial pool slot')
    }
    throw error
  }
}
export type Slot = Awaited<ReturnType<typeof createSlot>>
