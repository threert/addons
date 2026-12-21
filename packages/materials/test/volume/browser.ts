/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { uniform, vec4 } from 'three/tsl'
import {
  createVolumeLayer,
  evaluateVolume,
  volumeSampleBudget,
  type VolumeSettings,
  type VolumeRGBA,
  type VolumeVector,
} from '../../src/volume/index.ts'

const width = 32,
  height = 24
const bounds = { min: [-1, -1, -0.75], max: [1, 1, 1.25] } as const
function channels([u, v, w]: VolumeVector): VolumeRGBA {
  return [0.2 + 0.5 * u + 0.1 * v, v, 0.2 * u * w, 0.1 * w]
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

export async function run() {
  const renderer = new T.WebGPURenderer({ alpha: true, antialias: false })
  renderer.setSize(width, height, false)
  await renderer.init()
  check('isWebGPUBackend' in renderer.backend, 'WebGPU required')
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  check(!isFallbackAdapter, 'Hardware adapter required')
  device.onuncapturederror = e => console.error(e.error.message)
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const front = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 6)
  front.position.z = 3
  const angled = new T.PerspectiveCamera(42, width / height, 0.1, 6)
  angled.position.set(0.61, 0.3, 2.94)
  angled.lookAt(0, 0.04, 0.12)
  const sceneDepth = uniform(6)
  renderer.setClearColor(0, 0)
  const layer = createVolumeLayer(
    {
      ...bounds,
      sample(q) {
        return vec4(q.x.mul(0.5).add(q.y.mul(0.1)).add(0.2), q.y, q.x.mul(q.z).mul(0.2), q.z.mul(0.1))
      },
    },
    {
      scene: { sceneDepth },
      definition: {
        steps: 10,
        shadowSteps: 4,
        extinction: 1.55,
        ambient: [0.01, 0.02, 0.04],
        anisotropy: 0.32,
        emission: [0.03, 0.04, 0],
        albedo: [0.86, 0.55, 0.63],
        pointRadius: 0.19,
      },
    },
  )
  const table: { label: string; samples: number; maxError: number; energy: number }[] = []
  async function draw(
    label: string,
    patch: VolumeSettings,
    camera: T.OrthographicCamera | T.PerspectiveCamera = front,
    depth = 6,
  ) {
    layer.set(patch)
    sceneDepth.value = depth
    const samples = volumeSampleBudget(layer.definition)
    renderer.setRenderTarget(target)
    renderer.render(layer.scene, camera)
    renderer.setRenderTarget(null)
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    check(pixels instanceof Uint16Array && pixels.length === width * height * 4, 'Expected RGBA16F')
    let maxError = 0,
      energy = 0
    const forward = camera.getWorldDirection(new T.Vector3())
    const cast = new T.Raycaster()
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        cast.setFromCamera(new T.Vector2((2 * (x + 0.5)) / width - 1, 1 - (2 * (y + 0.5)) / height), camera)
        const axial = forward.dot(cast.ray.direction)
        const ray = {
          origin: cast.ray.origin.toArray(),
          direction: cast.ray.direction.toArray(),
          near: camera.near / axial,
          far: depth / axial,
        } as const
        const expected = evaluateVolume(ray, bounds, layer.definition, channels)
        check(expected.samples <= samples, 'Sampling budget exceeded')
        for (let c = 0; c < 4; c++) {
          const actual = T.DataUtils.fromHalfFloat(pixels[4 * (y * width + x) + c])
          const reference = expected.rgba[c]
          const error = Math.abs(actual - reference) / Math.max(1, reference)
          check(error < 0.0015, label + ' mismatch ' + [x, y, c] + ' GPU ' + actual + ' CPU ' + reference)
          maxError = Math.max(maxError, error)
          if (c < 3) energy += actual
        }
      }
    table.push({ label, samples, maxError, energy })
    return energy
  }
  try {
    const base = await draw('directional', {})
    const lit = await draw('point', { pointPosition: [0.15, -0.35, 0.25], pointIntensity: [1.6, 0.7, 0.03] })
    const shadowed = await draw('self-shadow', { pointShadowSteps: 4 })
    const glow = await draw('emission transport', { emissionSteps: 4 })
    const full = await draw('angled perspective', {}, angled)
    const clipped = await draw('opaque cutoff', {}, angled, 2.45)
    const hidden = await draw('fully hidden', {}, angled, 0.5)
    check(full > clipped && clipped > 0 && hidden === 0, 'Receiver cutoff did not clip the camera segment')
    check(
      lit > shadowed + 1 && shadowed > base + 1 && glow > shadowed + 1,
      'Missing point, shadow or glow response',
    )
    await draw('exterior source', { pointPosition: [1.55, 0.1, 1.4], anisotropy: -0.65 })
    await draw('coincident point', {
      steps: 1,
      pointPosition: [1 / width, -1 / height, 0.25],
      anisotropy: 0.85,
    })
    await draw('emission only', { extinction: 0 })
    check(
      (await draw('reset', {
        steps: 10,
        pointIntensity: [0, 0, 0],
        extinction: 1.55,
        anisotropy: 0.32,
        emissionSteps: 0,
        pointShadowSteps: 0,
      })) === base,
      'Uniform reset changed the original radiance',
    )
    return {
      adapter: { vendor, architecture, isFallbackAdapter },
      frames: table.length,
      pixels: width * height,
      maxError: Math.max(...table.map(r => r.maxError)),
      maxFieldSamples: Math.max(...table.map(r => r.samples)),
      table,
    }
  } finally {
    layer.dispose()
    target.dispose()
    renderer.dispose()
  }
}
