import * as Three from 'three/webgpu'
import { nativeBackend } from '../backend.ts'

// @types/three still targets r187. Keep the r188 dependency optional for hosts on that release.
interface PassTimer {
  begin(): void
  end(): Promise<{ start: number | null; delta: number } | null>
}
const { GPUTimer } = Three as typeof Three & {
  GPUTimer?: new (renderer: Three.WebGPURenderer) => PassTimer
}

/** Time Three.js passes for offline profiling. A missing pass has no GPU sample. */
export function createPassTimer(renderer: Three.WebGPURenderer) {
  const backend = nativeBackend(renderer) as
    | {
        device: GPUDevice
        resolveTimestamps?: () => void
        timestampQueryPool?: { pendingResolve?: Promise<void> | null }
      }
    | undefined
  const flush = backend?.resolveTimestamps?.bind(backend)
  if (!GPUTimer || !backend?.device.features.has('timestamp-query') || !flush) return
  const timer = new GPUTimer(renderer)
  return {
    begin: () => timer.begin(),
    async end() {
      const result = timer.end()
      // In a paused animation loop Three won't flush queries. Let all synchronous
      // stages submit first, then drain even if a previous readback was in flight.
      await Promise.resolve()
      flush()
      while (backend.timestampQueryPool?.pendingResolve) {
        await backend.timestampQueryPool.pendingResolve
        flush()
      }
      const sample = await result
      return sample?.start == null ? null : sample.delta
    },
  }
}
