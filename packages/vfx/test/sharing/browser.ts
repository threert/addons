import * as T from 'three/webgpu'
import {
  Fn,
  float,
  instanceIndex,
  storage,
  textureLoad,
  textureStore,
  uint,
  uniform,
  uvec2,
  vec4,
} from 'three/tsl'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import { shareGpuResources } from '@threert/vfx/webgpu/runtime'
import { check } from '../gpu-pool/audit.ts'

export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const renderer = new T.WebGPURenderer({ device, antialias: false })
  const target = new T.RenderTarget(8, 4)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 4)
  camera.position.z = 1
  const errors: string[] = []
  device.onuncapturederror = event => errors.push(event.error.message)
  device.pushErrorScope('validation')

  const energy = new T.StorageBufferAttribute(2, 1)
  const field = new T.StorageTexture(2, 1)
  const write = storage(energy, 'float', 2)
  const power = uniform(0.2)
  const producer = Fn(() => {
    const red = power.add(float(instanceIndex).mul(0.2))
    write.element(instanceIndex).assign(red)
    textureStore(field, uvec2(instanceIndex, 0), vec4(0, red.add(0.2), 0, 1))
  })().compute(2)
  let releases = 0
  const shared = shareGpuResources(renderer, { energy, field }, resources => {
    releases++
    producer.dispose()
    resources.energy.dispose()
    resources.field.dispose()
  })
  function consumer(id: string, index: number) {
    return defineEffect({
      id,
      duration: 2,
      inputs: { source: shared },
      create({ renderer, inputs }) {
        check(renderer, 'Expected the host renderer')
        const source = inputs.source
        check(source === shared, 'Expected the original GPU resource owner')
        const lease = source.acquire(renderer)
        const geometry = new T.PlaneGeometry()
        const material = new T.MeshBasicNodeMaterial()
        const red = storage(lease.resources.energy, 'float', 2).toReadOnly().element(uint(index))
        const green = textureLoad(lease.resources.field, uvec2(index, 0)).g
        material.fragmentNode = vec4(red, green, 0, 1)
        material.toneMapped = false
        return {
          object: new T.Mesh(geometry, material),
          dispose() {
            geometry.dispose()
            material.dispose()
            lease.dispose()
          },
        }
      },
    })
  }
  const host = { renderer, scene, camera }
  const frames: number[][] = []
  async function capture() {
    renderer.render(scene, camera)
    // Only the test reads the final output. The two materials read device data directly.
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 8, 4)
    frames.push([pixels[0], pixels[1], pixels[28], pixels[29]])
  }
  const players: Awaited<ReturnType<typeof createEffectPlayer>>[] = []
  try {
    await renderer.init()
    renderer.setClearColor(0, 0)
    renderer.setRenderTarget(target)
    const left = await createEffectPlayer(consumer('Left', 0), host)
    players.push(left)
    const right = await createEffectPlayer(consumer('Right', 1), host)
    players.push(right)
    const a = left.play({ origin: [-0.5, 0, 0], inputs: { source: shared } })
    const b = right.play({ origin: [0.5, 0, 0], inputs: { source: shared } })
    for (const value of [0.2, 0.4]) {
      power.value = value
      renderer.compute(producer)
      for (const player of players) player.update(1 / 60)
      await capture()
    }
    shared.dispose()
    a.dispose()
    check(releases === 0 && shared.references === 1, 'Producer storage released early')
    await capture()
    b.dispose()
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(!errors.length, errors.join('\n'))
    return {
      adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
      frames,
      releases,
    }
  } finally {
    renderer.setRenderTarget(null)
    for (const player of players) await player.dispose()
    shared.dispose()
    target.dispose()
    await renderer.dispose()
    device.destroy()
  }
}
