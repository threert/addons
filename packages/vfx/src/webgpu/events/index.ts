import { check, child } from '../../error.ts'
import { record } from '../../source.ts'
import type { GpuParticlePool, GpuParticleSubmission } from '../pool/types.ts'
import { graphLayouts, poolStates, type PoolState } from '../pool/state.ts'
import { planGraph } from './plan.ts'
import { createEdges } from './device.ts'
import { frameStep } from '../pool/frame.ts'
import { attachSchedule } from './state.ts'
import type { GpuEventGraph, GpuEventGraphOptions } from './types.ts'

export type * from './types.ts'
export { eventRoutes } from './routes.ts'
export { readEventSchedule } from './state.ts'

/** One shared-device DAG submission per update. Each source log is consumed
 * once. Delayed and repeating listeners retain their own pending activations.
 * An update(0) can flush queued commands but cannot replay earlier events.
 * Distinct incoming routes use the specified declaration order, producers
 * within a route keep the pool's concurrent reservation order. */
export async function createGpuEventGraph(options: GpuEventGraphOptions): Promise<GpuEventGraph> {
  record(options as unknown, '/events', ['pools', 'routes', 'eventScheduleCapacity'])
  record(options.pools as unknown, '/events/pools')
  const pools = new Map(Object.entries(options.pools))
  const seen = new Set<GpuParticlePool>(),
    states = new Map<string, PoolState>()
  let device: GPUDevice | undefined
  for (const [key, pool] of pools) {
    const path = child('/events/pools', key)
    const state = poolStates.get(pool)
    check(state && !pool.disposed, path, 'expected a live GPU particle pool')
    check(!seen.has(pool), path, 'the same pool cannot have multiple names')
    check(!device || device === state.device, path, 'all pools must share a GPU device')
    device = state.device
    seen.add(pool)
    states.set(key, state)
  }
  const plan = planGraph(
    new Map([...states].map(([key, state]) => [key, state.plan])),
    options.routes,
    options.eventScheduleCapacity,
  )
  const gpu = await createEdges(device!, plan, states)
  graphLayouts.set(seen, { pools, plan })
  let disposed = false,
    busy = false
  const detach: (() => void)[] = []
  function dispose() {
    if (disposed) return
    for (const state of states.values()) state.channelOwner?.retire()
    disposed = true
    for (const state of states.values()) {
      state.attachments.delete(dispose)
      state.graphs.delete(seen)
    }
    for (const release of detach) release()
    gpu.dispose()
  }
  function live() {
    if (disposed) throw Error('Disposed GPU event graph')
    check(!busy, '/events', 'graph update is already in progress')
  }
  for (const state of states.values()) state.channelOwner?.retire()
  for (const [key, state] of states) {
    if (pools.get(key)!.disposed) {
      dispose()
      check(false, child('/events/pools', key), 'pool was disposed during preparation')
    }
    state.attachments.add(dispose)
    state.graphs.add(seen)
  }
  for (const entry of gpu.schedules)
    detach.push(attachSchedule(pools.get(entry.edge.source)!, pools.get(entry.edge.target)!, entry))
  return {
    order: plan.order,
    get disposed() {
      return disposed
    },
    update(dt, inputs = {}) {
      live()
      for (const state of states.values()) state.channelOwner?.resume()
      busy = true
      try {
        record(inputs as unknown, '/events/inputs', [...pools.keys()])
        // Resolve callbacks before staging mutable commands. All validation
        // completes before the first GPU write and all commits follow submit.
        const templates = plan.edges.map(edge => ({
          template: typeof edge.burst === 'function' ? edge.burst() : edge.burst,
          eventCapacity: edge.eventCapacity,
          path: edge.path + '/burst',
        }))
        check(!disposed, '/events', 'graph was disposed while resolving a burst')
        const jobs = plan.order.map(key => {
          const state = states.get(key)!,
            incoming = plan.nodes.get(key)!.inputs
          const values = Object.hasOwn(inputs, key) ? inputs[key] : {}
          const job = state.commands.prepare(
            dt,
            values,
            incoming.map(edge => templates[edge.i]),
            true,
          )
          return { key, state, incoming, job, extra: 0, segment: values[frameStep], clockBytes: 0 }
        })
        const encoder = device!.createCommandEncoder({ label: 'VFX events | step' })
        const batches: number[] = []
        for (const item of jobs) {
          item.extra += item.state.encode(encoder, item.job)
          for (const [i, edge] of item.incoming.entries()) {
            item.state.channels?.beforeRoute(encoder)
            item.extra += gpu.encode(encoder, edge, item.job.texture)
            item.extra += item.state.channels?.afterRoute(encoder) ?? 0
            batches[edge.i] = item.job.batches[i]
          }
        }
        const encoded = encoder.finish()
        for (const item of jobs) {
          item.state.upload(item.job)
          for (const edge of item.incoming)
            if (edge.queue) item.clockBytes += gpu.upload(edge, item.segment, item.job.tick, item.job.data[7])
        }
        device!.queue.submit([encoded])
        const submissions: Record<string, GpuParticleSubmission> = Object.create(null)
        for (const { key, state, job, extra, clockBytes } of jobs) {
          const result = state.commit(job, extra)
          submissions[key] = clockBytes
            ? { ...result, uploadedBytes: result.uploadedBytes + clockBytes }
            : result
        }
        return { pools: submissions, batches }
      } finally {
        busy = false
      }
    },
    reset() {
      live()
      for (const pool of pools.values()) pool.reset()
    },
    dispose,
  }
}
