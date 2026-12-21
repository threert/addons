import * as T from 'three/webgpu'
import { float, uniform, vec4 } from 'three/tsl'
import {
  BSDF_FORMAT,
  createBsdfMeshMaterial,
  createBsdfProgram,
  prepareBsdfTransmission,
  type MaterialBsdf,
} from '@threert/materials/programs'

const source: MaterialBsdf = {
  format: BSDF_FORMAT,
  parameters: {
    fog: { type: 'float', unit: 'mm', default: 0, min: 0, max: 100 },
    index: { type: 'float', unit: 'ratio', default: 1.25, min: 0.5, max: 2 },
    forward: { type: 'float', unit: 'ratio', default: 0.5, min: 0, max: 1 },
  },
  base: {
    color: [1, 1, 1],
    roughness: 0,
    metalness: 0,
    ior: 1.5,
    transmission: 1,
    dispersion: 0.6,
    media: [
      { id: 'glass', ior: 1.5, thicknessMm: 30, absorptionPerMm: [0.004, 0.001, 0.002] },
      {
        id: 'fog',
        ior: { param: 'index' },
        thicknessMm: { param: 'fog' },
        absorptionPerMm: [0.003, 0.001, 0.002],
        scatteringPerMm: [0.08, 0.04, 0.02],
        forwardFraction: { param: 'forward' },
      },
      { id: 'liquid', ior: 1.3, thicknessMm: 50, absorptionPerMm: [0.001, 0, 0.002] },
      { id: 'film', ior: 1.1, thicknessMm: 0.5, absorptionPerMm: [0, 0, 0] },
    ],
  },
  layers: [],
}
export async function run() {
  const renderer = new T.WebGPURenderer({ antialias: false })
  const size = 16
  renderer.setSize(size, size, false)
  await renderer.init()
  const device = (renderer.backend as unknown as { device: GPUDevice }).device
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  if (isFallbackAdapter) throw Error('A hardware adapter is required')
  device.onuncapturederror = event => console.error(event.error.message)
  const target = new T.RenderTarget(size, size, { type: T.HalfFloatType })
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  const program = createBsdfProgram(source)
  const fog = uniform(0),
    index = uniform(1.25),
    forward = uniform(0.5)
  let reads = 0
  const material = createBsdfMeshMaterial(program, {
    inputs: { fog, index, forward },
    sceneColor(uv, lod = float(0)) {
      reads++
      // Red isolates the ballistic sample, green the broad forward lobe.
      // Blue retains the refracted position from both footprints.
      const wide = lod.greaterThan(1).select(float(1), float(0))
      return vec4(wide.oneMinus(), wide, uv.x, 1)
    },
  })
  const mesh = new T.Mesh(new T.PlaneGeometry(8, 8), material)
  scene.add(mesh)
  let maxError = 0,
    frames = 0
  try {
    if (reads !== 6 || program.spec.requirements.sampling?.sceneColor !== reads)
      throw Error('Unexpected backdrop cost')
    for (const [angle, d, eta, g] of [
      [0, 0, 1.25, 0.5],
      [0, 10, 1.25, 0.5],
      [0.65, 20, 1.35, 0],
      [0.65, 20, 1.35, 1],
      [0.65, 40, 0.5, 1],
      [0.65, 0, 0.5, 1],
    ]) {
      fog.value = d
      index.value = eta
      forward.value = g
      mesh.rotation.y = angle
      const cpu = prepareBsdfTransmission(program, { inputs: { fog: d, index: eta, forward: g } })(
        [0, 0, 1],
        [Math.sin(angle), 0, Math.cos(angle)],
      )
      const expected = [
        cpu.direct![0],
        cpu.scattered![1],
        cpu.transmittance[2] * (8.5 / size + cpu.rays[2].offset[0] / 2),
      ]
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.setRenderTarget(null)
      const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)
      if (!(data instanceof Uint16Array)) throw Error('Expected a half-float readback')
      for (const [i, x] of expected.entries()) {
        const y = T.DataUtils.fromHalfFloat(data[4 * (8 * size + 8) + i])
        const error = Math.abs(x - y)
        if (!(error < 0.0015))
          throw Error('Media frame ' + frames + ' channel ' + i + ' expected ' + x + ', received ' + y)
        maxError = Math.max(maxError, error)
      }
      frames++
    }
    return { adapter: { vendor, architecture, isFallbackAdapter }, frames, reads, maxError }
  } finally {
    mesh.geometry.dispose()
    material.dispose()
    target.dispose()
    renderer.dispose()
  }
}
