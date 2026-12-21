import type { WebGPURenderer } from 'three/webgpu'
import { check } from '../../error.ts'
import { nativeBackend } from '../backend.ts'
import { createPassTimer } from './pass-timer.ts'
import { PerformanceTimer } from './timer.ts'

/** A fresh, caller-owned playback. All callbacks submit synchronously. */
export interface EffectProbe {
  renderer: WebGPURenderer
  duration: number
  update(dt: number): unknown
  compute?(dt: number): unknown
  render(): void
  postprocess?(): void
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

// Clock, counters and timestamp queries belong to the renderer. Reserve it
// before creating a temporary play, including when a draw queues another probe.
const probes = new WeakMap<WebGPURenderer, Promise<void>>()
export async function withRendererProbe<T>(renderer: WebGPURenderer, run: () => Promise<T>): Promise<T> {
  const previous = probes.get(renderer)
  let release!: () => void
  const done = new Promise<void>(resolve => {
    release = resolve
  })
  probes.set(renderer, done)
  try {
    if (previous) await previous
    return await run()
  } finally {
    if (probes.get(renderer) === done) probes.delete(renderer)
    release()
  }
}

// In Three r188 scene and bloom nodes run once per frame. Offline probes can
// submit several poses in one animation tick. Manual hosts own their clock.
function probeClock(renderer: WebGPURenderer) {
  const clock = renderer as WebGPURenderer & { frameAutoUpdate?: boolean; updateFrame?(): void }
  if (!clock.frameAutoUpdate || !clock.updateFrame) return
  const advance = clock.updateFrame.bind(clock)
  clock.frameAutoUpdate = false
  return {
    advance() {
      clock.frameAutoUpdate = false
      advance()
      // Expose the original mode to synchronous host callbacks. No animation
      // tick can run until we yield, so adapters can tell who owns this pose.
      clock.frameAutoUpdate = true
    },
    pause() {
      clock.frameAutoUpdate = false
    },
    restore() {
      clock.frameAutoUpdate = true
    },
  }
}

/** Draw representative poses on the host destination while it is hidden. */
export function warmupEffect(probe: EffectProbe, times?: readonly number[]) {
  return withRendererProbe(probe.renderer, () => runWarmup(probe, times))
}

export async function runWarmup(probe: EffectProbe, times?: readonly number[]) {
  const device = deviceFor(probe)
  const samples = times ? [...times] : [0, 0.1, 0.3, 0.5, 0.75, 0.95].map(t => t * probe.duration)
  check(
    samples.length && samples.every((t, i) => t >= 0 && t < probe.duration && (!i || t > samples[i - 1])),
    '/probe/times',
    'expected increasing times in [0, duration)',
  )
  const clock = probeClock(probe.renderer)
  try {
    let previous = 0
    for (const t of samples) {
      clock?.advance()
      probe.update(t - previous)
      probe.compute?.(t - previous)
      probe.render()
      probe.postprocess?.()
      previous = t
    }
    clock?.pause()
    await device.queue.onSubmittedWorkDone()
  } finally {
    clock?.restore()
  }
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

export interface ProfileOptions {
  /** Also measure each explicit synchronous callback. Disabled by default. */
  stages?: boolean
}

type Stage = 'update' | 'compute' | 'render' | 'postprocess'

function metric(values: number[]) {
  const stats = distribution(values)
  return { ...stats, peakFrame: values.indexOf(stats.peak) }
}

type Metric = ReturnType<typeof metric>
interface Measurements {
  cpuMs: Metric
  gpuMs: Metric | null
  draws: Metric
  triangles: Metric
}

function samples() {
  const cpu: number[] = [],
    gpu: number[] = [],
    draws: number[] = [],
    triangles: number[] = []
  return {
    cpu,
    gpu,
    draws,
    triangles,
    report() {
      return {
        cpuMs: metric(cpu),
        gpuMs: gpu.length === cpu.length ? metric(gpu) : null,
        draws: metric(draws),
        triangles: metric(triangles),
      }
    },
  }
}

export interface EffectProfile extends Measurements {
  frames: number
  stages?: Partial<Record<Stage, Measurements>>
}

/** One timeline at 60 Hz. GPU markers include raw device submissions and idle gaps. */
export function profileEffect(probe: EffectProbe, options: ProfileOptions = {}): Promise<EffectProfile> {
  return withRendererProbe(probe.renderer, () => runProfile(probe, options))
}

export async function runProfile(probe: EffectProbe, options: ProfileOptions = {}): Promise<EffectProfile> {
  const device = deviceFor(probe)
  const frames = Math.ceil(probe.duration * 60)
  check(Number.isSafeInteger(frames), '/probe/duration', 'too many frames')
  const { info } = probe.renderer
  const { autoReset } = info
  const total = samples()
  const pass = options.stages ? createPassTimer(probe.renderer) : undefined
  const stages = new Map<Stage, ReturnType<typeof samples>>()
  const pending: Promise<void>[] = []
  function stage(name: Stage, submit: (dt: number) => unknown) {
    if (!options.stages) return submit
    const row = samples()
    stages.set(name, row)
    return (dt: number) => {
      const { drawCalls, triangles } = info.render
      pass?.begin()
      const start = performance.now()
      try {
        submit(dt)
      } finally {
        row.cpu.push(performance.now() - start)
        if (pass)
          pending.push(
            pass.end().then(ms => {
              if (ms !== null) row.gpu.push(ms)
            }),
          )
        row.draws.push(info.render.drawCalls - drawCalls)
        row.triangles.push(info.render.triangles - triangles)
      }
    }
  }
  const update = stage('update', dt => probe.update(dt))
  const compute = probe.compute && stage('compute', dt => probe.compute?.(dt))
  const render = stage('render', () => probe.render())
  const postprocess = probe.postprocess && stage('postprocess', () => probe.postprocess?.())
  const timer = new PerformanceTimer(device, { capacity: 1 })
  const clock = probeClock(probe.renderer)
  try {
    info.autoReset = false
    if (pass) {
      // r188 lazily allocates its query pool. Exclude that one-time cost from frame zero.
      pass.begin()
      await pass.end()
    }
    for (let i = 0; i < frames; i++) {
      clock?.advance()
      info.reset()
      timer.begin(i + 1)
      const dt = i ? 1 / 60 : 0
      update(dt)
      compute?.(dt)
      render(dt)
      postprocess?.(dt)
      timer.end()
      total.draws.push(info.render.drawCalls)
      total.triangles.push(info.render.triangles)
      clock?.pause()
      if (pending.length) {
        await Promise.all([timer.settled(), ...pending])
        pending.length = 0
      } else await timer.settled()
      const sample = timer.poll()
      check(sample?.cpuMs !== undefined, '/probe/timer', timer.stats.lastError ?? 'missing timing sample')
      total.cpu.push(sample.cpuMs)
      if (sample.gpuMs !== undefined) total.gpu.push(sample.gpuMs)
    }
    const report: EffectProfile = { frames, ...total.report() }
    if (options.stages)
      report.stages = Object.fromEntries(Array.from(stages, ([name, row]) => [name, row.report()]))
    return report
  } finally {
    clock?.restore()
    info.autoReset = autoReset
    timer.dispose()
    if (pending.length) await Promise.allSettled(pending)
  }
}
