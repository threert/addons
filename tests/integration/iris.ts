import * as T from 'three/webgpu'
import { createEffectPlayer } from '@threert/vfx/webgpu'
import { createScenePipeline } from '@threert/vfx/webgpu/runtime'
import iris from '../../examples/iris/iris.ts'
import { previewEffect } from '../../tools/preview/effect.ts'

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

export async function run() {
  const adapter = await navigator.gpu.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware required')
  const device = await adapter.requestDevice()
  const renderer = new T.WebGPURenderer({ device })
  const scene = new T.Scene()
  const mount = new T.Group()
  const wall = new T.Mesh(new T.PlaneGeometry(5, 5), new T.MeshBasicMaterial({ color: 0x00110a }))
  wall.position.z = -0.4
  scene.add(mount, wall)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 12)
  camera.position.z = 3
  const target = new T.RenderTarget(96, 96)
  device.pushErrorScope('validation')
  let override = false
  try {
    await renderer.init()
    renderer.info.autoReset = false
    const pipeline = createScenePipeline(renderer, {
      opaquePass: {
        render({ renderer }) {
          if (!override) return false
          renderer.setClearColor(0xff0000)
          renderer.clear(true, false, false)
          return true
        },
      },
    })
    try {
      const player = await createEffectPlayer(iris, { renderer, scene, camera, pipeline, maxPlays: 2 })
      const first = player.play({ parent: mount })
      async function read() {
        const frame = pipeline.render({ scene, camera, target })
        check(frame.draws.effects === 5 * player.active, 'Unexpected routed draw count')
        check(frame.opaquePass === override, 'Opaque pass routing failed')
        const pixel = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height)
        const center = 4 * (target.width * (target.height / 2) + target.width / 2 + 4)
        return pixel[center]
      }
      try {
        renderer.info.reset()
        player.update(0.98)
        const near = await read()
        override = true
        const red = await read()
        check(red > near + 30, 'Glass missed the new opaque color')
        wall.position.z = -4
        const deep = await read()
        check(deep > red + 5, 'Glass missed the changed wall depth')
        target.setSize(128, 96)
        camera.position.set(1, 0, 2)
        camera.lookAt(0, 0, 0)
        await read()
        check(renderer.info.compute.frameCalls === 1, 'Views must share the same particle step')
        mount.position.x = 0.15
        const second = player.play({ origin: [-0.42, 0, 0.3], scale: 0.5, seed: 32 })
        player.update(0.6)
        await read()
        first.stop()
        check(mount.children.length === 0, 'Mounted play still attached')
        player.update(0.25)
        await read()
        second.stop()
        check(player.active === 0, 'Live play after stop')
      } finally {
        await player.dispose()
      }
      check(pipeline.render({ scene, camera, target }).draws.effects === 0, 'A route leaked')
      await device.queue.onSubmittedWorkDone()
      const error = await device.popErrorScope()
      check(!error, error?.message ?? 'WebGPU error')
    } finally {
      pipeline.dispose()
    }
  } finally {
    wall.geometry.dispose()
    wall.material.dispose()
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
  const result = await previewEffect(iris, {
    width: 192,
    side: 192,
    steps: [0, 50],
    extent: 1.2,
    glow: 0.4,
    exposure: 1,
    quality: 0,
    layers: true,
    pipeline: true,
    copies: 2,
  })
  const stats = result.stats
  check(stats && stats.copies === 2 && stats.peakBytes > 0, 'Missing profile')
  check(stats.layers[0].draws.peak === 10 && stats.draws.peak === 10, 'Layer accounting missed routed draws')
  check(stats.layers[0].triangles.avg === stats.triangles.avg, 'Routed triangles differ')
  check(!stats.remainingRoots && !stats.warmRoots, 'Leaked roots')
  return {
    adapter: result.adapter,
    peakBytes: stats.peakBytes,
    retainedBytes: stats.retainedBytes,
    draws: stats.draws.peak,
  }
}
