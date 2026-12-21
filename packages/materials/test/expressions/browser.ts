/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { MaterialTextures } from '@threert/materials'
import {
  createCompositionMeshMaterial,
  createCompositionProgram,
  sceneInputs,
} from '@threert/materials/programs'
import { graph } from './graph.ts'

const width = 64,
  height = 8
function texture(...values: number[]) {
  const image = new T.DataTexture(new Uint8Array(values.flatMap(v => [v, v, v, 255])), values.length, 1)
  image.needsUpdate = true
  return image
}

/** A full plane makes the expected linear varying equal to the pixel-center U coordinate. */
export async function run() {
  const renderer = new T.WebGPURenderer({ antialias: false })
  renderer.setSize(width, height, false)
  await renderer.init()
  const device = (renderer.backend as unknown as { device: GPUDevice }).device
  if (!device || device.adapterInfo.isFallbackAdapter)
    throw new Error('A hardware WebGPU adapter is required.')
  device.onuncapturederror = e => console.error(e.error.message)
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  const scene = new T.Scene()
  const geometry = new T.PlaneGeometry(2, 2)
  geometry.setAttribute('gradient', new T.Float32BufferAttribute([0, 1, 0, 1], 1))
  const low = texture(24),
    high = texture(72),
    color = texture(50, 120),
    depth = texture(48, 160)
  const table = new MaterialTextures({ Height: low })
  let material: T.NodeMaterial | undefined
  try {
    const program = createCompositionProgram(graph, { maxInterpolators: 3 }, table)
    material = createCompositionMeshMaterial(
      program,
      geometry,
      sceneInputs({ color, depth: { texture: depth, projection: 'linear' } }),
    )
    scene.add(new T.Mesh(geometry, material))
    let maxError = 0
    for (const value of [24, 72]) {
      if (value === 72) table.setMany({ Height: high })
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.setRenderTarget(null)
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
      if (!(pixels instanceof Uint16Array) || pixels.length !== width * height * 4)
        throw new Error('Expected RGBA16F readback.')
      for (let i = 0; i < width * height; i++) {
        const u = ((i % width) + 0.5) / width
        const expected = [
          u * 0.5 + value / 255,
          (value + (u < 0.5 ? 50 : 120)) / 255,
          (u < 0.5 ? 76 : 132) / 255,
          1,
        ]
        for (const [channel, target] of expected.entries()) {
          const actual = T.DataUtils.fromHalfFloat(pixels[4 * i + channel])
          const delta = Math.abs(actual - target)
          if (!(delta < 0.002))
            throw new Error(`Pixel ${i}, channel ${channel}: expected ${target}, received ${actual}`)
          maxError = Math.max(maxError, delta)
        }
      }
    }
    const { vendor, architecture } = device.adapterInfo
    return {
      vendor,
      architecture,
      frames: 2,
      pixels: width * height * 2,
      maxError,
      sampling: program.spec.requirements.sampling,
    }
  } finally {
    material?.dispose()
    table.dispose()
    for (const image of [low, high, color, depth]) image.dispose()
    geometry.dispose()
    target.dispose()
    renderer.dispose()
  }
}
