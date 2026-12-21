import type { Object3D, WebGPURenderer } from 'three/webgpu'
import { summarize, type Counts, type LayerSample, type Sample } from './report.ts'

export interface Playback {
  update(time: number, dt: number): unknown
  dispose(): unknown
  roots?: Map<Object3D, string>
}

export type ByLayer = Map<string, LayerSample>

export async function gpuTime(renderer: WebGPURenderer, timestamps: boolean) {
  if (!timestamps) return null
  const [render, compute] = await Promise.all([
    renderer.resolveTimestampsAsync('render'),
    renderer.info.compute.frameCalls ? renderer.resolveTimestampsAsync('compute') : 0,
  ])
  if (render === undefined || compute === undefined) return null
  return render + compute
}

// Attribute the counts actually submitted for each object, including its children.
// Run this extra bookkeeping only when the caller requests a layer table.
function countLayers(renderer: WebGPURenderer, roots: Map<Object3D, string>, layers: ByLayer) {
  const original = renderer.getRenderObjectFunction()
  renderer.setRenderObjectFunction((...args) => {
    let node: Object3D | null = args[0]
    while (node && !roots.has(node)) node = node.parent
    const target = node && layers.get(roots.get(node)!)
    const stats = renderer.info.render
    const { drawCalls, triangles } = stats
    if (original) original.call(renderer, ...args)
    else renderer.renderObject(...args)
    if (target) {
      target.draws += stats.drawCalls - drawCalls
      target.triangles += stats.triangles - triangles
    }
  })
  return () => renderer.setRenderObjectFunction(original)
}

export async function measure(
  renderer: WebGPURenderer,
  device: GPUDevice,
  play: Playback,
  draw: () => void,
  present: () => void,
  background: Counts,
  frames: number,
  layers?: ByLayer,
) {
  const samples: Sample[] = []
  const restore = layers && play.roots && countLayers(renderer, play.roots, layers)
  const timestamps = device.features.has('timestamp-query')
  try {
    for (let f = 0; f < frames; f++) {
      renderer.info.reset()
      if (layers)
        for (const row of layers.values()) {
          row.draws = row.triangles = 0
          if (row.updateMs !== undefined) row.updateMs = 0
        }
      const start = performance.now()
      const pending = play.update(f / 60, f ? 1 / 60 : 0)
      if (pending instanceof Promise) await pending
      const updated = performance.now()
      draw()
      const { drawCalls, triangles } = renderer.info.render
      present()
      const end = performance.now()
      // Drain outside CPU samples. Queue completion is never reported as GPU execution time.
      const gpuMs = await gpuTime(renderer, timestamps)
      if (!timestamps && f % 6 === 5) await device.queue.onSubmittedWorkDone()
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
    return summarize(samples)
  } finally {
    restore?.()
  }
}
