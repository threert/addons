import * as T from 'three/webgpu'
import { createGpuFluid } from '@threert/vfx/webgpu/runtime'
import {
  createVolumeLayer,
  createIsoSurface,
  evaluateVolume,
  volumeSampleBudget,
  type VolumeSettings,
  type VolumeVector,
} from '@threert/materials/programs'

const width = 32,
  height = 24,
  cells = 16
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

// Independently interpolate the diagnostic state in float64. The drawing path
// samples the resident half-float texture directly, without a CPU upload.
function sampleGrid(state: Float32Array) {
  const at = (u: number) => Math.min(cells - 1, Math.max(0, u * cells - 0.5))
  return ([u, v, w]: VolumeVector) => {
    const x = at(u),
      y = at(v),
      z = at(w)
    const i = Math.floor(x),
      j = Math.floor(y),
      k = Math.floor(z)
    const value: [number, number, number, number] = [0, 0, 0, 0]
    for (let a = 0; a < 2; a++)
      for (let b = 0; b < 2; b++)
        for (let c = 0; c < 2; c++) {
          const weight = (a ? x - i : 1 + i - x) * (b ? y - j : 1 + j - y) * (c ? z - k : 1 + k - z)
          if (weight === 0) continue
          const offset = 8 * (((k + c) * cells + j + b) * cells + i + a) + 4
          for (let channel = 0; channel < 4; channel++) value[channel] += state[offset + channel] * weight
        }
    return value
  }
}

export async function run() {
  const renderer = new T.WebGPURenderer({ alpha: true, antialias: false })
  renderer.setSize(width, height, false)
  await renderer.init()
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 6)
  camera.position.z = 3
  renderer.setClearColor(0, 0)
  try {
    const { backend } = renderer
    check('device' in backend && backend.device instanceof GPUDevice, 'WebGPU required')
    const { device } = backend
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
    check(!isFallbackAdapter, 'Hardware adapter required')
    device.onuncapturederror = e => console.error(e.error.message)
    const fluid = await createGpuFluid(renderer, {
      resolution: [cells, cells, cells],
      min: [-1, -1, -1],
      max: [1, 1, 1],
      pressureIterations: 3,
      buoyancy: 0,
      weight: 0,
      combustion: { burnRate: 3, ignitionTemperature: 0.2, heatYield: 1, smokeYield: 0.5, emissionYield: 2 },
      sources: [
        { position: [-0.24, 0, 0], radius: 0.35, fuel: 2, temperature: 1 },
        { position: [0.32, 0, 0], radius: 0.5, density: 4 },
      ],
    })
    try {
      const layer = createVolumeLayer(fluid, {
        definition: {
          steps: 16,
          shadowSteps: 4,
          extinction: 1.6,
          densityScale: 1.9,
          ambient: [0, 0, 0],
          lightColor: [0, 0, 0],
          albedo: [0.95, 0.86, 0.71],
          pointPosition: [0.45, 0.15, 0.35],
          pointRadius: 0.15,
          flame: [2.5, 0.2, 0.03],
          hot: [5, 1.7, 0.5],
        },
      })
      async function draw(patch: VolumeSettings) {
        layer.set(patch)
        renderer.setRenderTarget(target)
        renderer.render(layer.scene, camera)
        renderer.setRenderTarget(null)
        const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
        check(read instanceof Uint16Array && read.length === width * height * 4, 'Expected RGBA16F')
        const frame = Float32Array.from(read, v => T.DataUtils.fromHalfFloat(v))
        check(frame.every(Number.isFinite), 'Non-finite fluid render')
        return frame
      }
      try {
        for (let step = 0; step < 7; step++) fluid.update(0.1)
        const direct = await draw({})
        const glow = await draw({ emissionSteps: 4 })
        const lit = await draw({ pointIntensity: [0.17, 0.53, 1.3] })
        const shaded = await draw({ pointShadowSteps: 4 })
        const full = await draw({ lightColor: [1, 0.9, 0.6] })
        const { state } = await fluid.readSnapshot()
        const sample = sampleGrid(state)
        const samples = volumeSampleBudget(layer.definition)
        let peak = 0,
          offAxis = 0,
          shadowLoss = 0,
          maxError = 0
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const k = 4 * (y * width + x)
            peak = Math.max(peak, direct[k])
            // This part of the image has smoke on the viewing ray and no burning fuel.
            if (x >= 20 && direct[k] === 0 && direct[k + 3] > 0.1) offAxis = Math.max(offAxis, glow[k])
            shadowLoss = Math.max(shadowLoss, lit[k + 2] - shaded[k + 2])
            const ray = {
              origin: [(2 * (x + 0.5)) / width - 1, 1 - (2 * (y + 0.5)) / height, 3],
              direction: [0, 0, -1],
              near: 0.1,
              far: 6,
            } as const
            const expected = evaluateVolume(ray, fluid, layer.definition, sample)
            check(expected.samples <= samples, 'Field sampling budget exceeded')
            for (let c = 0; c < 4; c++) {
              const error = Math.abs(full[k + c] - expected.rgba[c]) / Math.max(1, expected.rgba[c])
              check(
                error < 0.008,
                'Fluid mismatch ' + [x, y, c] + ' GPU ' + full[k + c] + ' CPU ' + expected.rgba[c],
              )
              maxError = Math.max(maxError, error)
            }
          }
        check(peak > 0.05, 'Fuel did not emit')
        check(offAxis > 0.001, 'Unlit smoke did not receive scattered fire')
        check(shadowLoss > 0.005, 'No point shadow in the smoke')
        const surface = await createIsoSurface(renderer, fluid, { definition: { level: 0.08 } })
        let surfaceIndices: number
        try {
          const args = surface.mesh.geometry.getIndirect()!
          const count = async () => new Uint32Array(await renderer.getArrayBufferAsync(args))[0]
          surfaceIndices = await count()
          check(surfaceIndices > 0 && surfaceIndices % 3 === 0, 'Expected triangles for live fluid density')
          fluid.reset()
          surface.update()
          check((await count()) === 0, 'Stale isosurface after reset')
        } finally {
          surface.dispose()
        }
        const empty = await draw({})
        check(
          empty.every(v => v === 0),
          'Stale volume after reset',
        )
        return {
          adapter: { vendor, architecture, isFallbackAdapter },
          peak,
          offAxis,
          shadowLoss,
          surfaceIndices,
          maxError,
          samples,
        }
      } finally {
        layer.dispose()
      }
    } finally {
      fluid.dispose()
    }
  } finally {
    target.dispose()
    renderer.dispose()
  }
}
