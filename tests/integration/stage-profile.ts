import { OrthographicCamera, RenderTarget, Scene, StorageBufferAttribute, WebGPURenderer } from 'three/webgpu'
import { Fn, float, instanceIndex, storage } from 'three/tsl'
import { profileEffect } from '@threert/vfx/webgpu'

export async function run() {
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const timestamps = adapter.features.has('timestamp-query')
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] })
  const renderer = new WebGPURenderer({ device })
  const target = new RenderTarget(64, 64)
  const scene = new Scene(),
    camera = new OrthographicCamera()
  const attribute = new StorageBufferAttribute(256, 1)
  const data = storage(attribute, 'float', 256)
  const kernel = Fn(() => {
    data.element(instanceIndex).assign(float(instanceIndex))
  })().compute(256)
  device.onuncapturederror = event => console.error(event.error.message)
  try {
    await renderer.init()
    if ('frameAutoUpdate' in renderer) renderer.frameAutoUpdate = false
    renderer.setRenderTarget(target)
    const draw = () => renderer.render(scene, camera)
    const probe = {
      renderer,
      duration: 0.05,
      update() {
        const encoder = device.createCommandEncoder()
        encoder.beginComputePass().end()
        device.queue.submit([encoder.finish()])
      },
      compute() {
        renderer.compute(kernel)
      },
      render: draw,
      postprocess: draw,
    }
    // Drain active timers on error before profiling again with the host loop paused.
    try {
      await profileEffect(
        {
          ...probe,
          postprocess() {
            draw()
            throw Error('test failure')
          },
        },
        { stages: true },
      )
      throw Error('Expected a failed pass')
    } catch (error) {
      if (!(error instanceof Error && error.message === 'test failure')) throw error
    }
    const report = await profileEffect(probe, { stages: true })
    return { timestamps, report }
  } finally {
    renderer.setRenderTarget(null)
    kernel.dispose()
    attribute.dispose()
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
