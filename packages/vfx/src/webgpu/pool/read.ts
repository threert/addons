import type { Vec3 } from '../../types.ts'
import { eventBytes, headerBytes } from './plan.ts'
import type { GpuParticleBuffers, GpuParticleEvent, GpuParticleStats } from './types.ts'

export function decodeStats(bytes: ArrayBuffer, capacity: number): GpuParticleStats {
  const n = new Uint32Array(bytes, 0, headerBytes / 4)
  return {
    frame: n[15],
    tick: n[13],
    steps: n[14],
    alive: n[1],
    requested: n[6],
    admitted: n[5],
    dropped: n[7],
    killed: n[8],
    expired: n[9],
    faults: n[10],
    contacts: n[11],
    eventCount: Math.min(capacity, n[12]),
    eventOverflow: Math.max(0, n[12] - capacity),
  }
}

/** A diagnostic or event request captures one point in queue order. Header
 * and events are copied together so an intervening simulation cannot pair
 * an old count with a new event stream. Particle records are never mapped. */
export function snapshots(device: GPUDevice, buffers: GpuParticleBuffers, capacity: number) {
  const pending = new Set<GPUBuffer>()
  async function copy<T>(includeEvents: boolean, decode: (bytes: ArrayBuffer) => T): Promise<T> {
    const size = headerBytes + (includeEvents ? capacity * eventBytes : 0)
    const buffer = device.createBuffer({
      label: 'VFX pool | snapshot',
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    pending.add(buffer)
    try {
      const encoder = device.createCommandEncoder({ label: 'VFX pool | snapshot' })
      encoder.copyBufferToBuffer(buffers.indirect, 0, buffer, 0, headerBytes)
      if (includeEvents)
        encoder.copyBufferToBuffer(buffers.events, 0, buffer, headerBytes, capacity * eventBytes)
      device.queue.submit([encoder.finish()])
      await buffer.mapAsync(GPUMapMode.READ)
      return decode(buffer.getMappedRange())
    } finally {
      if (pending.delete(buffer)) buffer.destroy()
    }
  }
  function readStats(): Promise<GpuParticleStats> {
    return copy(false, bytes => decodeStats(bytes, capacity))
  }
  function readEvents(): Promise<readonly GpuParticleEvent[]> {
    if (!capacity) return Promise.resolve([])
    return copy(true, bytes => {
      const n = new Uint32Array(bytes),
        f = new Float32Array(bytes)
      const point = (i: number): Vec3 => [f[i], f[i + 1], f[i + 2]]
      const kind = ['birth', 'contact', 'death'] as const
      return Array.from({ length: Math.min(capacity, n[12]) }, (_, i) => {
        const at = (headerBytes + i * eventBytes) / 4
        return {
          kind: kind[n[at]],
          batch: n[at + 1],
          index: n[at + 2],
          time: f[at + 7],
          age: f[at + 11],
          lifetime: f[at + 15],
          position: point(at + 4),
          velocity: point(at + 8),
          normal: point(at + 12),
        }
      })
    })
  }
  function dispose() {
    for (const buffer of pending) buffer.destroy()
    pending.clear()
  }
  return { readStats, readEvents, dispose }
}
