import { createPassTimer } from '@threert/vfx/webgpu/runtime'
import type { Object3D, WebGPURenderer } from 'three/webgpu'
import { summarize, type Counts, type LayerSample, type Sample } from './report.ts'

export interface Playback {
  update(time: number, dt: number): unknown
  dispose(): unknown
  roots?: Map<Object3D, string>
}

export type ByLayer = Map<string, LayerSample>

// Attribute the counts actually submitted for each object, including its children.
// Run this extra bookkeeping only when the caller requests a layer table.
function countLayers(
  renderer: WebGPURenderer,
  roots: Map<Object3D, string>,
  layers: ByLayer,
  routed: boolean,
) {
  // Scene pipelines replace the renderer hook per pass. Count their final
  // submissions after routing instead of counting skipped candidates.
  function count(node: Object3D | null, submit: () => void) {
    while (node && !roots.has(node)) node = node.parent
    const target = node && layers.get(roots.get(node)!)
    const stats = renderer.info.render
    const { drawCalls, triangles } = stats
    submit()
    if (target) {
      target.draws += stats.drawCalls - drawCalls
      target.triangles += stats.triangles - triangles
    }
  }
  if (routed) {
    const previous = renderer.renderObject
    const own = Object.hasOwn(renderer, 'renderObject')
    renderer.renderObject = (...args) => count(args[0], () => previous.call(renderer, ...args))
    return () => {
      if (own) renderer.renderObject = previous
      else Reflect.deleteProperty(renderer, 'renderObject')
    }
  }
  const original = renderer.getRenderObjectFunction()
  renderer.setRenderObjectFunction((...args) =>
    count(args[0], () => (original ? original.call(renderer, ...args) : renderer.renderObject(...args))),
  )
  return () => renderer.setRenderObjectFunction(original)
}

export async function measure(
  renderer: WebGPURenderer,
  device: GPUDevice,
  play: Playback,
  draw: () => void,
  present: () => void,
  background: Counts & { bytes?: number },
  frames: number,
  layers?: ByLayer,
  routed = false,
) {
  const samples: Sample[] = []
  let peakBytes = 0
  const restore = layers && play.roots && countLayers(renderer, play.roots, layers, routed)
  const timer = createPassTimer(renderer)
  let active = false
  try {
    for (let f = 0; f < frames; f++) {
      renderer.info.reset()
      if (layers)
        for (const row of layers.values()) {
          row.draws = row.triangles = 0
          if (row.updateMs !== undefined) row.updateMs = 0
        }
      timer?.begin()
      active = !!timer
      const start = performance.now()
      const pending = play.update(f / 60, f ? 1 / 60 : 0)
      if (pending instanceof Promise) await pending
      const updated = performance.now()
      draw()
      const { drawCalls, triangles } = renderer.info.render
      present()
      const end = performance.now()
      if (background.bytes !== undefined)
        peakBytes = Math.max(peakBytes, renderer.info.memory.total - background.bytes)
      // Drain outside CPU samples. Queue completion is never reported as GPU execution time.
      active = false
      const gpuMs = (await timer?.end()) ?? null
      if (!timer && f % 6 === 5) await device.queue.onSubmittedWorkDone()
      samples.push({
        updateMs: updated - start,
        renderMs: end - updated,
        gpuMs,
        draws: drawCalls - background.draws,
        triangles: triangles - background.triangles,
        layers: layers && Object.fromEntries(Array.from(layers, ([key, row]) => [key, { ...row }])),
      })
    }
    await device.queue.onSubmittedWorkDone()
    return { ...summarize(samples), peakBytes }
  } finally {
    restore?.()
    if (active) await timer?.end()
  }
}
