import * as T from 'three/webgpu'
import { anchor, createAnchorRuntime, createAnchorRibbon } from '../../src/webgpu/links/index.ts'

const width = 128,
  height = 96

export async function run() {
  const renderer = new T.WebGPURenderer({ alpha: true, antialias: false })
  renderer.setSize(width, height, false)
  await renderer.init()
  const { backend } = renderer
  if (!('device' in backend) || !(backend.device instanceof GPUDevice)) throw new Error('Expected WebGPU')
  const { vendor, architecture, isFallbackAdapter } = backend.device.adapterInfo
  if (isFallbackAdapter) throw new Error('Hardware adapter required')
  backend.device.onuncapturederror = e => console.error(e.error.message)
  renderer.setClearColor(0, 0)
  const target = new T.RenderTarget(width, height)
  const scene = new T.Scene(),
    group = new T.Group()
  scene.add(group)
  const camera = new T.OrthographicCamera(-1, 1, 0.75, -0.75, 0.1, 10)
  camera.position.z = 2
  const rig = createAnchorRuntime({ teleportDistance: 0.4 })
  const blade = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2)
  rig.register('blade', blade)
  const tip = anchor('blade', t => [0, 0.25 * Math.sin(Math.PI * t), 0], 1)
  const trail = createAnchorRibbon(tip, {
    width: 0.31,
    duration: 1,
    color: [1, 0.1, 0],
    tailColor: [0, 0.1, 1],
    maxSamples: 40,
  })
  group.add(trail.mesh)
  function step(time: number, x: number) {
    blade.setMatrixAt(1, new T.Matrix4().makeTranslation(x, 0, 0))
    rig.begin(time)
    trail.update(rig.sample(tip))
  }
  async function draw() {
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    if (!(pixels instanceof Uint8Array)) throw new Error('Expected RGBA8')
    return pixels
  }
  function coverage(pixels: Uint8Array) {
    let left = 0,
      right = 0,
      red = 0,
      blue = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(pixels[i], pixels[i + 2]) <= 4) continue
      if ((i / 4) % width < width / 2) {
        left++
        if (pixels[i + 2] > pixels[i]) blue++
      } else {
        right++
        if (pixels[i] > pixels[i + 2]) red++
      }
    }
    return { left, right, red, blue }
  }
  try {
    for (let i = 0; i <= 96; i++) step(i / 96, 1.6 * (i / 96) - 0.8)
    const pixels = await draw()
    group.position.set(5, -2, 3)
    group.scale.set(2, 0.5, 3)
    group.rotation.z = 0.5
    const moved = await draw()
    if (!pixels.every((x, i) => moved[i] === x))
      throw new Error('Display parent reapplied the world transform')
    camera.position.set(0, 2, 0)
    camera.up.set(0, 0, -1)
    camera.lookAt(0, 0, 0)
    const side = coverage(await draw())
    step(1.01, -0.8)
    const cut = coverage(await draw())
    return { adapter: { vendor, architecture }, front: coverage(pixels), side, cut }
  } finally {
    trail.dispose()
    rig.dispose()
    blade.geometry.dispose()
    blade.material.dispose()
    blade.dispose()
    target.dispose()
    renderer.dispose()
  }
}
