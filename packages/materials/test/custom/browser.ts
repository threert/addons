import * as T from 'three/webgpu'
import { vec3, wgslFn } from 'three/tsl'
import { defineMaterial } from '@threert/materials'

const shade = wgslFn<T.Node[]>(
  'fn pulse(time:f32, gain:f32, normal:vec3f) -> vec3f { return vec3f(time,gain,normal.x); }',
)
const program = defineMaterial({
  id: 'Pulse',
  parameters: {
    shift: { type: 'float', stage: 'vertex', min: -0.25, max: 0.25, default: 0 },
    gain: { type: 'float', stage: 'fragment', default: 0.2 },
  },
  displacement: 0.25,
  vertex: ({ position, inputs }) => ({
    position: position.add(vec3(inputs.shift, 0, 0)),
    normal: vec3(0.6, 0, 0.8),
  }),
  fragment: ({ inputs, time, normal }) => ({
    color: shade(time, inputs.gain, normal) as T.Node<'vec3'>,
    opacity: 0.75,
  }),
})

export async function run() {
  const renderer = new T.WebGPURenderer({ antialias: false, alpha: true })
  const width = 32,
    height = 8
  renderer.setSize(width, height, false)
  await renderer.init()
  const device = (renderer.backend as unknown as { device: GPUDevice }).device
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  if (isFallbackAdapter) throw Error('A hardware adapter is required')
  device.onuncapturederror = e => console.error(e.error.message)
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  const scene = new T.Scene()
  const binding = program.createMeshMaterial({ time: 0.1 })
  const mesh = new T.InstancedMesh(new T.PlaneGeometry(0.25, 1.2), binding.material, 2)
  mesh.setMatrixAt(0, new T.Matrix4().makeTranslation(-0.5, 0, 0))
  mesh.setMatrixAt(1, new T.Matrix4().makeTranslation(0.5, 0, 0))
  scene.add(mesh)
  renderer.setClearColor(0, 0)
  let maxError = 0
  async function verify(shift: number, time: number, gain: number) {
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    const result = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    if (!(result instanceof Uint16Array)) throw Error('Expected half float RGBA')
    for (let x = 0; x < width; x++) {
      const inside = Math.abs(x + 0.5 - 8 - shift * 16) < 2 || Math.abs(x + 0.5 - 24 - shift * 16) < 2
      const expected = inside ? [time, gain, 0.6, 0.75] : [0, 0, 0, 0]
      for (const [i, v] of expected.entries()) {
        const actual = T.DataUtils.fromHalfFloat(result[4 * (4 * width + x) + i])
        const error = Math.abs(v - actual)
        if (!(error < 0.002))
          throw Error('Pixel ' + x + ' channel ' + i + ' expected ' + v + ' received ' + actual)
        maxError = Math.max(error, maxError)
      }
    }
  }
  try {
    await verify(0, 0.1, 0.2)
    binding.update(0.5, { shift: 0.25, gain: 0.8 })
    await verify(0.25, 0.5, 0.8)
    binding.update(0.9, { shift: -0.25 })
    await verify(-0.25, 0.9, 0.8)
    return { adapter: { vendor, architecture, isFallbackAdapter }, frames: 3, instances: 2, maxError }
  } finally {
    mesh.geometry.dispose()
    mesh.dispose()
    binding.dispose()
    target.dispose()
    renderer.dispose()
  }
}
