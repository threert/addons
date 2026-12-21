import * as T from 'three/webgpu'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import { presets } from '../../examples/presets/index.ts'

export async function run({ capture = false } = {}) {
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const renderer = new T.WebGPURenderer({ device })
  const side = capture ? 320 : 128
  const target = new T.RenderTarget(side, side)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1.06, 1.06, 1.06, -1.06, 0.1, 20)
  camera.position.z = 4
  const ids: string[] = []
  const images: string[] = []
  device.pushErrorScope('validation')
  try {
    await renderer.init()
    renderer.setSize(side, side, false)
    renderer.setClearColor(0x080d1b)
    for (const preset of presets) {
      const player = await createEffectPlayer(defineEffect(preset), { scene, renderer, camera })
      try {
        player.play({ seed: 73 })
        let prior: Uint8Array | undefined
        renderer.setRenderTarget(target)
        for (const offset of [0.17, 0.23]) {
          player.update(offset * preset.duration)
          renderer.render(scene, camera)
          const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, side, side)
          if (!(pixels instanceof Uint8Array)) throw Error('Expected RGBA8')
          let lit = 0,
            changed = 0
          for (let i = 0; i < pixels.length; i += 4) {
            if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 20) lit++
            if (
              prior &&
              (pixels[i] !== prior[i] || pixels[i + 1] !== prior[i + 1] || pixels[i + 2] !== prior[i + 2])
            )
              changed++
          }
          if (!lit || (prior && !changed)) throw Error('Empty or stationary preset ' + preset.id)
          prior = pixels
        }
        ids.push(preset.id)
        if (capture) {
          renderer.setRenderTarget(null)
          renderer.render(scene, camera)
          images.push(renderer.domElement.toDataURL('image/png'))
        }
      } finally {
        await player.dispose()
      }
      if (scene.children.length) throw Error('Unreleased preset ' + preset.id)
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    return { adapter: adapter.info.architecture, ids, images }
  } finally {
    renderer.setRenderTarget(null)
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
