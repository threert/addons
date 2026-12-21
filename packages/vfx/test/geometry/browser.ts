import * as T from 'three/webgpu'
import { positionLocal, normalLocal, uv, vec3, vec4 } from 'three/tsl'
import { defineGeometry, resolveGeometry } from '../../src/webgpu/geometry/index.ts'
import { check } from '../gpu-pool/audit.ts'

/** Exercise a position update and a topology swap on the same Mesh. A
 * material offset moves the rendered footprint four pixels to the right. */
export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const renderer = new T.WebGPURenderer({ device, antialias: false, alpha: true })
  const target = new T.RenderTarget(64, 64)
  const geometry = resolveGeometry(
    defineGeometry({
      kind: 'factory',
      create: () => new T.PlaneGeometry(0.5, 1, 2, 2),
      update(g, { time }) {
        if (time === 2) return new T.PlaneGeometry(1.5, 1, 8, 4)
        if (g.attributes.position.count !== 9) return new T.PlaneGeometry((time + 1) * 0.5, 1, 2, 2)
        const { position, uv } = g.attributes
        for (let i = 0; i < position.count; i++) position.setX(i, (uv.getX(i) - 0.5) * (time + 1) * 0.5)
      },
    }),
  )
  const material = new T.MeshBasicNodeMaterial()
  material.positionNode = positionLocal.add(vec3(0.125, 0, 0))
  material.fragmentNode = vec4(uv(), normalLocal.z, 1)
  const mesh = new T.Mesh(geometry.geometry, material)
  const scene = new T.Scene()
  scene.add(mesh)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 4)
  camera.position.z = 1
  const coverage: number[] = []
  let geometryWrites = 0
  const write = device.queue.writeBuffer
  device.queue.writeBuffer = function (buffer, offset, data, start, length) {
    if (buffer.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) geometryWrites++
    write.call(this, buffer, offset, data, start, length)
  }
  const errors: string[] = []
  device.onuncapturederror = event => errors.push(event.error.message)
  device.pushErrorScope('validation')
  try {
    await renderer.init()
    renderer.setClearColor(0, 0)
    renderer.setRenderTarget(target)
    for (const time of [0, 1, 2, 0]) {
      mesh.geometry = geometry.update({ time })
      renderer.render(scene, camera)
      // A second view of the same pose must reuse the first view's buffers.
      const afterFirst = geometryWrites
      renderer.render(scene, camera)
      check(
        geometryWrites === afterFirst,
        'Second view re-uploaded ' + (geometryWrites - afterFirst) + ' geometry buffers',
      )
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 64)
      const width = (time + 1) * 16
      const left = 36 - width / 2
      let filled = 0
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) {
          const i = (64 * y + x) * 4
          const visible = x >= left && x < left + width && y >= 16 && y < 48
          check(pixels[i + 3] === (visible ? 255 : 0), 'Unexpected plane footprint')
          if (!visible) continue
          filled++
          check(pixels[i + 2] === 255, 'Incorrect normal orientation')
          const expected = (x - left + 0.5) / width
          check(Math.abs(pixels[i] / 255 - expected) < 0.005, 'Incorrect interpolated plane UV')
        }
      coverage.push(filled)
    }
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(!errors.length, errors.join('\n'))
    return { adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture }, coverage }
  } finally {
    device.queue.writeBuffer = write
    renderer.setRenderTarget(null)
    material.dispose()
    geometry.dispose()
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
