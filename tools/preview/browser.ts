import { createScenePipeline } from '@threert/vfx/webgpu/runtime'
import * as T from 'three/webgpu'
import { vec2, vec3, vec4, screenUV, texture, smoothstep } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { gpuTime, measure, type ByLayer, type Playback } from './measure.ts'

export interface Settings {
  width: number
  side: number
  steps: number[]
  exposure: number
  glow: number
  extent: number
  quality: number
  layers?: boolean
  profile?: boolean
  copies?: number
  orbit?: number
  pipeline?: boolean
}
export interface Context {
  scene: T.Scene
  camera: T.OrthographicCamera
  renderer: T.WebGPURenderer
  seed: number
  target: T.RenderTarget
  pipeline?: ReturnType<typeof createScenePipeline>
}
type Start = (context: Context, layers?: ByLayer) => Promise<Playback> | Playback

export async function preview(
  settings: Settings,
  duration: number,
  start: Start,
  capture?: (frame: number, data: string) => Promise<void>,
) {
  const { width, side, steps, quality, exposure, glow, extent, profile = true } = settings
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const timestamps = profile && adapter.features.has('timestamp-query')
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] })
  const errors: string[] = []
  device.addEventListener('uncapturederror', e => errors.push(e.error.message))
  device.pushErrorScope('validation')
  const renderer = new T.WebGPURenderer({ device, antialias: true, alpha: false, trackTimestamp: timestamps })
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(
    (-extent * width) / side,
    (extent * width) / side,
    extent,
    -extent,
    0.05,
    48,
  )
  const angle = settings.orbit ?? 0
  camera.position.set(12 * Math.sin(angle), 0, 12 * Math.cos(angle))
  camera.lookAt(0, 0, 0)
  camera.coordinateSystem = T.WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  function backdrop(aspect: number) {
    const falloff = screenUV.sub(0.5).mul(vec2(aspect, 1)).length()
    scene.backgroundNode = vec4(
      vec3(0.0012, 0.002, 0.006).add(vec3(0.006, 0.011, 0.026).mul(smoothstep(0, 0.72, falloff).oneMinus())),
      1,
    )
  }
  backdrop(width / side)
  scene.add(new T.HemisphereLight(0xd4e2ff, 0x8777ae, 1.25))
  const key = new T.DirectionalLight(0xffe6ca, 2.2)
  key.position.set(-4, 6, 5)
  const rim = new T.DirectionalLight(0x83c3ff, 2.4)
  rim.position.set(3, 2, -3)
  scene.add(key, rim)
  const target = new T.RenderTarget(width, side, {
    type: T.HalfFloatType,
    colorSpace: T.LinearSRGBColorSpace,
    samples: 4,
  })
  const context: Context = { scene, camera, renderer, seed: 73, target }
  let play: Playback | undefined
  try {
    await renderer.init()
    if (settings.pipeline) context.pipeline = createScenePipeline(renderer)
    renderer.setSize(width, side, false)
    renderer.toneMapping = T.NeutralToneMapping
    renderer.toneMappingExposure = exposure
    renderer.info.autoReset = false
    const present = new T.RenderPipeline(renderer)
    const base = texture(target.texture)
    const glowPass = bloom(base, glow, 0.64, 0.52)
    present.outputNode = vec4(base.rgb.add(glowPass.rgb).max(vec3(0)), 1)
    const draw = () => {
      if (context.pipeline) {
        context.pipeline.render({ scene, camera, target })
        return
      }
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.setRenderTarget(null)
    }
    const rows: { f: number; draws: number; triangles: number }[] = []
    try {
      // Warm the host alone. First play includes preparation and the first completed GPU frame.
      const children = scene.children.length
      if (profile) {
        renderer.info.reset()
        draw()
        present.render()
        await gpuTime(renderer, timestamps)
        await device.queue.onSubmittedWorkDone()
      }
      const firstStart = performance.now()
      play = await start(context)
      const startMs = performance.now() - firstStart
      let firstFrameMs = 0
      const last = Math.max(...steps)
      for (let f = 0; f <= last; f++) {
        await play.update(f / 60, f ? 1 / 60 : 0)
        if (!steps.includes(f) && !(profile && f === 0)) continue
        renderer.info.reset()
        draw()
        const { drawCalls: draws, triangles } = renderer.info.render
        present.render()
        if (f === 0 && profile) {
          await device.queue.onSubmittedWorkDone()
          firstFrameMs = performance.now() - firstStart
        }
        if (!steps.includes(f)) {
          await gpuTime(renderer, timestamps)
          continue
        }
        if (capture)
          await capture(f, renderer.domElement.toDataURL(quality ? 'image/jpeg' : 'image/png', quality || 1))
        await gpuTime(renderer, timestamps)
        rows.push({ f, draws, triangles })
        if (errors.length) throw Error(errors[0])
      }
      await device.queue.onSubmittedWorkDone()
      const previous = play
      play = undefined
      await previous.dispose()
      const warmRoots = scene.children.length - children
      let stats:
        | (Awaited<ReturnType<typeof measure>> & {
            copies: number
            width: number
            height: number
            startMs: number
            firstFrameMs: number
            retainedBytes: number
            warmRoots: number
            remainingRoots: number
          })
        | undefined
      if (profile) {
        const height = settings.side
        // Measure the host background rather than assuming a particular sky mesh.
        renderer.info.reset()
        draw()
        const { drawCalls: draws, triangles } = renderer.info.render
        present.render()
        await gpuTime(renderer, timestamps)
        await device.queue.onSubmittedWorkDone()
        const bytes = renderer.info.memory.total
        const layers: ByLayer | undefined = settings.layers ? new Map() : undefined
        play = await start(context, layers)
        await device.queue.onSubmittedWorkDone()
        const sample = await measure(
          renderer,
          device,
          play,
          draw,
          () => present.render(),
          { draws, triangles, bytes },
          Math.ceil(duration * 60),
          layers,
          !!context.pipeline,
        )
        const measured = play
        play = undefined
        await measured.dispose()
        await device.queue.onSubmittedWorkDone()
        stats = {
          width,
          height,
          ...sample,
          copies: settings.copies ?? 1,
          startMs,
          firstFrameMs,
          retainedBytes: renderer.info.memory.total - bytes,
          warmRoots,
          remainingRoots: scene.children.length - children,
        }
        if (warmRoots || stats.remainingRoots) throw Error('Preview left scene roots after disposal')
      }
      const error = await device.popErrorScope()
      if (error) errors.push(error.message)
      if (errors.length) throw Error(errors[0])
      return {
        vendor: adapter.info.vendor,
        adapter: adapter.info.architecture,
        three: T.REVISION,
        side,
        width,
        steps: rows.length,
        exposure,
        glow,
        extent,
        rows,
        stats,
      }
    } finally {
      try {
        await play?.dispose()
      } finally {
        glowPass.dispose()
        present.dispose()
      }
    }
  } finally {
    context.pipeline?.dispose()
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
