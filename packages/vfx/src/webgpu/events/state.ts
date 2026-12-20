import { check } from '../../error.ts'
import { poolStates } from '../pool/state.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { Edge } from './plan.ts'
import type { GpuEventScheduleStats } from './types.ts'

export interface ScheduledQueue {
  readonly edge: Edge
  readonly buffer: GPUBuffer
}

const incoming = new WeakMap<GpuParticlePool, Set<ScheduledQueue>>()
const attached = new WeakMap<GpuParticlePool, Set<GPUBuffer>>()
const reading = new WeakSet<GpuParticlePool>()
export function schedulesOf(pool: GpuParticlePool) {
  return [...(incoming.get(pool) ?? [])]
}

export function attachSchedule(source: GpuParticlePool, target: GpuParticlePool, queue: ScheduledQueue) {
  if (!incoming.has(target)) incoming.set(target, new Set())
  incoming.get(target)!.add(queue)
  for (const pool of [source, target]) {
    if (!attached.has(pool)) attached.set(pool, new Set())
    attached.get(pool)!.add(queue.buffer)
  }
  return () => {
    incoming.get(target)?.delete(queue)
    for (const pool of [source, target]) attached.get(pool)?.delete(queue.buffer)
  }
}

/** Resetting either participant invalidates its pending device events. */
export function clearEventSchedules(pool: GpuParticlePool) {
  const queues = attached.get(pool)
  if (!queues?.size) return
  const { device } = poolStates.get(pool)!
  const encoder = device.createCommandEncoder({ label: 'VFX events | clear schedules' })
  for (const buffer of queues) encoder.clearBuffer(buffer)
  device.queue.submit([encoder.finish()])
}

/** Optional diagnostics only. No queued particle payload is mapped. */
export async function readEventSchedule(pool: GpuParticlePool): Promise<readonly GpuEventScheduleStats[]> {
  const owner = poolStates.get(pool)
  check(owner && !pool.disposed, '/events/read', 'expected a live GPU pool')
  check(!reading.has(pool), '/events/read', 'a schedule snapshot is already pending')
  const queues = schedulesOf(pool)
  if (!queues.length) return []
  const { device } = owner
  const bytes = 24
  const stage = device.createBuffer({
    label: 'VFX events | schedule snapshot',
    size: queues.length * bytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  reading.add(pool)
  try {
    const encoder = device.createCommandEncoder({ label: 'VFX events | schedule statistics' })
    for (const [i, { buffer }] of queues.entries())
      encoder.copyBufferToBuffer(buffer, 0, stage, i * bytes, bytes)
    device.queue.submit([encoder.finish()])
    await stage.mapAsync(GPUMapMode.READ)
    const data = new Uint32Array(stage.getMappedRange())
    return queues.map(({ edge }, i) => {
      const j = i * 6
      const kind = (['birth', 'contact', 'death'] as const)[edge.kind & 3]
      return {
        kind,
        source: edge.source,
        target: edge.target,
        track: edge.timing!.track,
        capacity: edge.queue!.capacity,
        pending: data[j],
        peak: data[j + 1],
        admitted: data[j + 2],
        dropped: data[j + 3],
        cancelled: data[j + 4],
        fired: data[j + 5],
      }
    })
  } finally {
    reading.delete(pool)
    stage.destroy()
  }
}
