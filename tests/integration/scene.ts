import {
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  WebGPURenderer,
} from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { defineMaterial } from '@threert/materials'
import { anchor, createEffectPlayer, defineEffect, instances, mesh, simulation } from '@threert/vfx/webgpu'
import { flare } from '../../examples/orbit/flare.ts'
import { createScenePipeline } from '@threert/vfx/webgpu/runtime'

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

export async function run() {
  const renderer = new WebGPURenderer({ antialias: false })
  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  const target = new RenderTarget(32, 32)
  const material = new MeshBasicMaterial()
  material.color.setRGB(0.25, 0, 0)
  const wall = new Mesh(new PlaneGeometry(2, 2), material)
  wall.position.z = -1
  scene.add(wall)
  const shader = defineMaterial({
    id: 'Capture',
    parameters: { bias: { default: 0, min: 0, max: 1 } },
    requirements: { semantics: ['screenUV'], sceneColor: true, sceneDepth: true },
    fragment({ screenUV, sceneColor, sceneDepth, inputs, time }) {
      return vec4(sceneColor!(screenUV!).r, sceneDepth!.mul(0.125), inputs.bias.add(time), 1)
    },
  })
  const left = new PlaneGeometry(0.8, 1).translate(-0.5, 0, 0)
  const right = new PlaneGeometry(0.8, 1).translate(0.5, 0, 0)
  const burst = structuredClone(flare)
  burst.timeline.pulse.count = 1
  const emitter = burst.layers.sparks.settings
  emitter.motion.shape.scale = [0.001, 0.001, 0.001]
  emitter.startSize = [0.18, 0.18]
  emitter.lifetime = 1
  emitter.output.material = shader.spec.id
  const effect = defineEffect({
    duration: 1,
    timeline: [{ signal: 'flare', at: 0 }],
    simulation: simulation({
      definition: burst,
      programs: [shader],
      anchors: { tip: anchor('left', [0, 0, 0.1]) },
    }),
    layers: {
      left: mesh({ geometry: left, material: shader }),
      right: instances({ geometry: right, material: shader, count: 1, inputs: () => ({ bias: 0.25 }) }),
    },
  })
  try {
    await renderer.init()
    const { backend } = renderer
    check('device' in backend && backend.device instanceof GPUDevice, 'WebGPU required')
    const { device } = backend
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
    check(!isFallbackAdapter, 'Hardware adapter required')
    device.onuncapturederror = e => console.error(e.error.message)
    let tint = false
    const pipeline = createScenePipeline(renderer, {
      opaquePass: {
        render({ renderer }) {
          if (!tint) return false
          renderer.setClearColor(0xff0000, 1)
          renderer.clear(true, false, false)
          return true
        },
      },
    })
    try {
      const player = await createEffectPlayer(effect, { renderer, scene, camera, pipeline })
      async function sample(red: number, depth: number, time: number) {
        const frame = pipeline.render({ scene, camera, target })
        check(frame.draws.opaque === 1 && frame.draws.effects === 3, JSON.stringify(frame.draws))
        check(frame.opaquePass === tint, 'Unexpected opaque pass replacement')
        const { width: w, height: h } = target
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h)
        const values = [0.25, 0.75, 0.5].map((u, i) => {
          const k = 4 * (w * h * 0.5 + u * w)
          const value = Array.from(pixels.slice(k, k + 3))
          const expected = [red, depth / 8, time + (i === 1 ? 0.25 : 0)]
          check(
            value.every((v, j) => Math.abs(v - expected[j] * 255) < 2),
            JSON.stringify({ expected, value }),
          )
          return value
        })
        return values
      }
      try {
        player.play()
        player.update(0.125)
        const first = await sample(0.25, 3, 0.125)
        target.setSize(48, 24)
        wall.position.z = -2
        tint = true
        player.update(0.25)
        const resized = await sample(1, 4, 0.375)
        await device.queue.onSubmittedWorkDone()
        return { vendor, architecture, first, resized }
      } finally {
        await player.dispose()
        check(pipeline.render({ scene, camera, target }).draws.effects === 0, 'Stale effect')
      }
    } finally {
      pipeline.dispose()
    }
  } finally {
    wall.geometry.dispose()
    material.dispose()
    left.dispose()
    right.dispose()
    target.dispose()
    renderer.dispose()
  }
}
