import type { WebGPURenderer } from 'three/webgpu'
import { check } from '../../error.ts'
import { nativeBackend } from '../backend.ts'
import { PerformanceTimer } from './timer.ts'

/** A fresh, caller-owned playback. Both callbacks submit synchronously. */
export interface EffectProbe {
  renderer: WebGPURenderer
  duration: number
  update(dt: number): unknown
  render(): void
}

function deviceFor({ renderer, duration }: EffectProbe) {
  check(
    Number.isFinite(duration) && duration > 0,
    '/probe/duration',
    'expected a positive duration in seconds',
  )
  const backend = nativeBackend(renderer)
  check(backend, '/probe/renderer', 'initialize a WebGPU renderer first')
  return backend.device
}

/** Draw representative poses on the host destination while it is hidden. */
export async function warmupEffect(probe: EffectProbe, times?: readonly number[]) {
  const device = deviceFor(probe)
  const samples = times ? [...times] : [0, 0.1, 0.3, 0.5, 0.75, 0.95].map(t => t * probe.duration)
  check(
    samples.length && samples.every((t, i) => t >= 0 && t < probe.duration && (!i || t > samples[i - 1])),
    '/probe/times',
    'expected increasing times in [0, duration)',
  )
  let previous = 0
  for (const t of samples) {
    probe.update(t - previous)
    probe.render()
    previous = t
  }
  await device.queue.onSubmittedWorkDone()
}

export function distribution(values: readonly number[]) {
  if (!values.length || values.some(x => !Number.isFinite(x) || x < 0)) throw Error('Invalid preview sample')
  const sorted = [...values].sort((a, b) => a - b)
  return {
    avg: values.reduce((a, b) => a + b, 0) / values.length,
    p95: sorted[Math.ceil(values.length * 0.95) - 1],
    peak: sorted[sorted.length - 1],
  }
}

/** One timeline at 60 Hz. GPU markers include raw device submissions and idle gaps. */
export async function profileEffect(probe: EffectProbe) {
  const device = deviceFor(probe)
  const frames = Math.ceil(probe.duration * 60)
  check(Number.isSafeInteger(frames), '/probe/duration', 'too many frames')
  const timer = new PerformanceTimer(device, { capacity: 1 })
  const { info } = probe.renderer
  const { autoReset } = info
  const cpu: number[] = [],
    gpu: number[] = [],
    draws: number[] = [],
    triangles: number[] = []
  try {
    info.autoReset = false
    for (let i = 0; i < frames; i++) {
      info.reset()
      timer.begin(i + 1)
      probe.update(i ? 1 / 60 : 0)
      probe.render()
      timer.end()
      draws.push(info.render.drawCalls)
      triangles.push(info.render.triangles)
      await timer.settled()
      const sample = timer.poll()
      check(sample?.cpuMs !== undefined, '/probe/timer', timer.stats.lastError ?? 'missing timing sample')
      cpu.push(sample.cpuMs)
      if (sample.gpuMs !== undefined) gpu.push(sample.gpuMs)
    }
    return {
      frames,
      cpuMs: distribution(cpu),
      gpuMs: gpu.length === frames ? distribution(gpu) : null,
      draws: distribution(draws),
      triangles: distribution(triangles),
    }
  } finally {
    info.autoReset = autoReset
    timer.dispose()
  }
}
export type EffectProfile = Awaited<ReturnType<typeof profileEffect>>
