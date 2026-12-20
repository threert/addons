import { VfxRuntime } from '@threert/vfx/webgpu'
import {
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  WebGPUCoordinateSystem,
  WebGPURenderer,
} from 'three/webgpu'
import { furnace, heatPair, prepareLibrary, type LibraryDocument } from '../../examples/foundry/host.ts'

const width = 256
const height = 144

/** Count lit pixels on each side before the browser presents the canvas. */
function coverage(canvas: HTMLCanvasElement) {
  const copy = document.createElement('canvas')
  copy.width = width
  copy.height = height
  const context = copy.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('Missing canvas readback context')
  return () => {
    context.drawImage(canvas, 0, 0)
    const pixels = context.getImageData(0, 0, width, height).data
    let left = 0
    let right = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 8) continue
      if ((i / 4) % width < width / 2) left++
      else right++
    }
    return { left, right }
  }
}

export async function render(library: LibraryDocument) {
  if (!navigator.gpu) throw Error('WebGPU is unavailable in this browser')
  const canvas = document.createElement('canvas')
  const measure = coverage(canvas)
  const renderer = new WebGPURenderer({ canvas, alpha: false, antialias: false })
  await renderer.init()
  try {
    const { backend } = renderer
    if (!('device' in backend) || !(backend.device instanceof GPUDevice)) {
      throw Error('WebGPU device unavailable')
    }
    const { device } = backend
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
    if (isFallbackAdapter !== false) throw Error('A hardware WebGPU adapter is required')
    device.onuncapturederror = event => console.error(event.error.message)
    renderer.setSize(width, height, false)
    renderer.setClearColor(0, 1)
    const camera = new OrthographicCamera(-width / height, width / height, 1, -1, 0.05, 50)
    camera.coordinateSystem = WebGPUCoordinateSystem
    camera.position.set(0, 0, 4)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    const scene = new Scene()
    const light = new DirectionalLight(0xffe1be, 2)
    light.position.set(2, 4, 3)
    scene.add(light, new HemisphereLight(0xd8eeff, 0x918289, 1.6))
    const world = new VfxRuntime(renderer)
    try {
      await prepareLibrary(library).load(world, { camera, scene })
      scene.add(world.root)
      const pair = heatPair(world)
      function draw() {
        const { calls, submitted } = world.update(0.5)
        renderer.render(scene, camera)
        return { calls, submitted, ...measure() }
      }
      const before = draw()
      if (!pair.data) throw Error('Missing field data')
      pair.data.setFields([furnace(0.75)])
      const after = draw()
      await device.queue.onSubmittedWorkDone()
      return { vendor, architecture, before, after }
    } finally {
      await world.dispose()
    }
  } finally {
    renderer.dispose()
  }
}
