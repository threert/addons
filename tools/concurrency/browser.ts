import { OrthographicCamera, RenderTarget, REVISION, Scene, WebGPURenderer } from 'three/webgpu'
import { workloads } from '../../tests/fixtures/presets/index.ts'
import { gpuTime } from '../preview/measure.ts'
import { summarize, type Sample } from '../preview/report.ts'
import { stress } from './stress.ts'
import { grid, launch, type Mode, modes } from './play.ts'

const width = 1024,
  height = 576,
  warmup = 6
type Workload = (typeof workloads)[number]

function compare(actual: Uint8Array[], expected: Uint8Array[]) {
  let maxDelta = 0,
    changedPixels = 0,
    litPixels = 0
  for (const [index, pixels] of actual.entries()) {
    const reference = expected[index]
    for (let i = 0; i < pixels.length; i += 4) {
      let delta = 0
      for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(pixels[i + c] - reference[i + c]))
      maxDelta = Math.max(maxDelta, delta)
      if (delta > 1) changedPixels++
      if (pixels[i] || pixels[i + 1] || pixels[i + 2] || pixels[i + 3]) litPixels++
    }
  }
  if (!litPixels) throw Error('All sampled frames were empty')
  return { maxDelta, changedPixels, litPixels }
}

// Use an independent renderer per mode so asset caches do not favor the last run.
async function measure(device: GPUDevice, workload: Workload, mode: Mode, frames: number, heavy: boolean) {
  const { preset, count } = workload
  const timestamps = device.features.has('timestamp-query')
  const renderer = new WebGPURenderer({ device, trackTimestamp: timestamps, antialias: false, alpha: true })
  const target = new RenderTarget(width, height)
  const scene = new Scene()
  const aspect = width / height
  const { rows, extent } = grid(count, aspect)
  if (heavy && preset.id === 'burning')
    for (const row of rows) {
      row.x *= 0.7
      row.y *= 0.7
    }
  const camera = new OrthographicCamera(-extent * aspect, extent * aspect, extent, -extent, 0.1, 20)
  camera.position.z = 5
  try {
    await renderer.init()
    renderer.info.autoReset = false
    renderer.setClearColor(0, 0)
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    await gpuTime(renderer, timestamps)
    const memory = renderer.info.memory
    const bytes = () => memory.total - memory.readbackBuffersSize - memory.programsSize
    const baseline = bytes()
    let peakBytes = 0
    const samples: Sample[] = []
    const snapshots: Uint8Array[] = []
    const play = await launch(mode, scene, preset, rows)
    let host: ReturnType<typeof stress>
    try {
      if (heavy) host = stress(preset.id, scene, renderer, target)
      let time = 0
      const checkpoints = new Set([0.2, 0.5, 0.8].map(t => Math.ceil(frames * t)))
      for (let i = 1; i <= warmup + frames; i++) {
        // Cover the same lifespan even when a quick run requests only a few samples.
        const phase = i <= warmup ? (0.05 * i) / warmup : 0.05 + (0.95 * (i - warmup)) / (frames + 1)
        const previous = time
        time = preset.duration * phase
        renderer.info.reset()
        const start = performance.now()
        play.update(time, time - previous)
        const updated = performance.now()
        host?.update(time)
        renderer.render(scene, camera)
        const end = performance.now()
        const { drawCalls: draws, triangles } = renderer.info.render
        const gpuMs = await gpuTime(renderer, timestamps)
        if (!timestamps) await device.queue.onSubmittedWorkDone()
        if (i <= warmup) continue
        samples.push({ updateMs: updated - start, renderMs: end - updated, gpuMs, draws, triangles })
        peakBytes = Math.max(peakBytes, bytes() - baseline)
        if (checkpoints.has(i - warmup)) {
          const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
          if (!(pixels instanceof Uint8Array) || pixels.length !== 4 * width * height)
            throw Error('Expected RGBA8')
          snapshots.push(pixels)
        }
      }
      await device.queue.onSubmittedWorkDone()
      return { stats: { ...summarize(samples), peakBytes }, snapshots }
    } finally {
      try {
        await play.dispose()
      } finally {
        host?.dispose()
      }
    }
  } finally {
    renderer.setRenderTarget(null)
    target.dispose()
    renderer.dispose()
  }
}

export async function run({
  frames,
  only,
  stress: heavy = false,
}: {
  frames: number
  only?: string
  stress?: boolean
}) {
  const selected = workloads.filter(({ preset }) => !only || preset.id === only)
  if (!selected.length)
    throw Error('No matching workload. Available IDs are ' + workloads.map(w => w.preset.id).join(', '))
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
  })
  const results = []
  device.pushErrorScope('validation')
  try {
    for (const workload of selected) {
      let reference: Uint8Array[] | undefined
      for (const mode of modes) {
        const { stats, snapshots } = await measure(device, workload, mode, frames, heavy)
        reference ??= snapshots
        const diff = compare(snapshots, reference)
        results.push({ id: workload.preset.id, count: workload.count, mode, ...stats, ...diff })
      }
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    return {
      vendor: adapter.info.vendor,
      adapter: adapter.info.architecture,
      three: REVISION,
      width,
      height,
      frames,
      warmup,
      stress: heavy,
      results,
    }
  } finally {
    device.destroy()
  }
}
