import type { DataRow, DataShape } from '../../data/types.ts'
import type { Value } from '../../types.ts'
import { header, type Ring } from './state.ts'
import type { GpuChannelSnapshot } from './types.ts'

/** A single optional copy owns both counts and payloads for a committed epoch. */
export async function receive<S extends DataShape>(
  device: GPUDevice,
  bank: GPUBuffer,
  ring: Ring,
  stage: GPUBuffer,
  sources: readonly string[],
  epoch: number,
  time: number,
): Promise<GpuChannelSnapshot<S>> {
  const encoder = device.createCommandEncoder({ label: 'VFX channels | snapshot' })
  encoder.copyBufferToBuffer(bank, ring.base * 4, stage, 0, ring.words * 4)
  device.queue.submit([encoder.finish()])
  await stage.mapAsync(GPUMapMode.READ)
  return decodeRing<S>(stage.getMappedRange(), ring, sources, epoch, time)
}

export function decodeRing<S extends DataShape>(
  bytes: ArrayBuffer,
  ring: Ring,
  sources: readonly string[],
  epoch: number,
  time: number,
): GpuChannelSnapshot<S> {
  const u = new Uint32Array(bytes),
    f = new Float32Array(bytes)
  const { stride, spec, columns } = ring
  const messages = Array.from({ length: u[1] }, (_, index) => {
    const row = header + ((u[0] + index) % spec.capacity) * stride
    const data: Record<string, Value> = Object.create(null)
    for (const [field, offset] of Object.entries(columns)) {
      const i = row + offset,
        type = spec.fields[field]
      data[field] = type === 'uint' ? u[i] : type === 'float' ? f[i] : [f[i], f[i + 1], f[i + 2]]
    }
    return {
      epoch: u[row],
      time: u[row + 1] + u[row + 2] / 1e6,
      source: sources[u[row + 3]],
      batch: u[row + 4],
      index: u[row + 5],
      publisher: u[row + 6],
      data: data as DataRow<S>,
    }
  })
  return { messages, time, epoch, published: u[2], dropped: u[3], expired: u[4], faults: u[5] }
}
