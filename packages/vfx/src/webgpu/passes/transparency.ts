import * as T from 'three/webgpu'
import { float, outputStruct, screenUV, texture, vec4 } from 'three/tsl'
import { releaseDrawResources } from '../release.ts'
import { MaterialPassError } from '../materials/passes.ts'
import { registerTarget, type sceneDraw, type Schedule } from './scene-routing.ts'
import type { VfxPassFrame } from './stack.ts'
import {
  planTransparency,
  type TransparencyMode,
  type TransparencyPlan,
  type TransparencyOptions,
  type TransparencyFallbackReason,
} from './transparency-plan.ts'
import { transparencyQueue, transparencyViews, type TransparencyQueue } from './transparency-views.ts'

export interface TransparencyResult extends Omit<TransparencyPlan, 'reason'> {
  readonly reason?: TransparencyFallbackReason
  /** Native, weighted, native overlay and fullscreen submissions this frame. */
  readonly draws: Readonly<{ base: number; weighted: number; overlay: number; fullscreen: number }>
  /** Weighted targets retained for reuse, including across same-size mode switches. */
  readonly heldBytes: number
}

function buffers(owner: object, composite: T.RenderTarget) {
  const depthTexture = new T.DepthTexture(1, 1, T.FloatType)
  const target = new T.RenderTarget(1, 1, {
    count: 2,
    type: T.HalfFloatType,
    depthTexture,
    colorSpace: T.LinearSRGBColorSpace,
    generateMipmaps: false,
    samples: 0,
  })
  const [sum, thickness] = target.textures
  sum.name = 'VFX weighted color'
  thickness.name = 'VFX optical thickness'
  thickness.format = T.RedFormat
  depthTexture.name = 'VFX transparent depth test'
  registerTarget(owner, target, true)
  const clear = new T.NodeMaterial(),
    resolve = new T.NodeMaterial()
  try {
    clear.name = 'VFX weighted depth copy'
    clear.depthTest = clear.depthWrite = true
    clear.depthFunc = T.AlwaysDepth
    clear.fog = clear.toneMapped = false
    clear.blending = T.NoBlending
    clear.depthNode = texture(composite.depthTexture!, screenUV).r
    clear.fragmentNode = outputStruct(vec4(0), float(0))
    const a = texture(sum, screenUV),
      tau = texture(thickness, screenUV).r
    resolve.name = 'VFX weighted resolve'
    resolve.depthTest = resolve.depthWrite = resolve.fog = resolve.toneMapped = false
    resolve.transparent = true
    resolve.blending = T.NormalBlending
    resolve.fragmentNode = vec4(a.rgb.div(a.a.max(1e-8)), tau.negate().exp2().oneMinus())
    const seed = new T.QuadMesh(clear),
      blend = new T.QuadMesh(resolve)
    function draw(renderer: T.WebGPURenderer, gather: () => void) {
      const autoClear = renderer.autoClear
      try {
        renderer.setRenderTarget(target)
        renderer.autoClear = true
        seed.render(renderer)
        renderer.autoClear = false
        gather()
        // Let the hardware blend over the current composite. This pass only
        // samples the two gather attachments and never reads its destination.
        renderer.setRenderTarget(composite)
        blend.render(renderer)
      } finally {
        renderer.setRenderTarget(composite)
        renderer.autoClear = autoClear
      }
    }
    return {
      target,
      draw,
      dispose() {
        releaseDrawResources([clear, resolve, target])
      },
    }
  } catch (error) {
    return releaseDrawResources([clear, resolve, target], error)
  }
}

type Draw = ReturnType<typeof sceneDraw>
export function transparencyStage(
  owner: object,
  renderer: T.WebGPURenderer,
  composite: T.RenderTarget,
  settings: Required<TransparencyOptions>,
) {
  const views = transparencyViews(renderer, settings.depthScale)
  let storage: ReturnType<typeof buffers> | undefined
  let heldBytes = 0
  function resize(width: number, height: number) {
    if (!storage || (storage.target.width === width && storage.target.height === height)) return
    // Drop the old GPU textures now. setSize does not materialize new ones
    // before the first pass, including when a budget fallback is active.
    storage.target.setSize(width, height)
    heldBytes = 0
  }
  function prepare(schedule: Schedule, mode: TransparencyMode = settings.mode) {
    const { width, height } = composite
    resize(width, height)
    let plan: Omit<TransparencyPlan, 'reason'> & { reason?: TransparencyFallbackReason } = planTransparency(
      width,
      height,
      { ...settings, mode },
    )
    const draws = { base: 0, weighted: 0, overlay: 0, fullscreen: 0 }
    const queues = new Map<T.Material, TransparencyQueue>()
    const prepared = new Map<T.Material, T.NodeMaterial>()
    let base = false,
      weighted = false,
      overlay = false
    views.prune()
    if (plan.mode === 'weighted')
      try {
        for (const entries of schedule.stages.values())
          for (const [source, stage] of entries) {
            if (stage !== 'effects' || queues.has(source)) continue
            const queue = transparencyQueue(source)
            if (queue === 'base') base = true
            else if (queue === 'overlay') overlay = true
            else {
              prepared.set(source, views.select(source, queue))
              weighted = true
            }
            queues.set(source, queue)
          }
      } catch (error) {
        // Decide before submitting any geometry. A mixed partial fallback
        // would change the interleaving of the unsupported surfaces.
        if (!(error instanceof MaterialPassError) || settings.fallback === 'error') throw error
        plan = { ...plan, mode: 'sorted', reason: 'material', bytes: 0, fullscreenDraws: 0 }
        weighted = false
      }
    function draw(active: Draw, scene: T.Scene, camera: VfxPassFrame['camera']) {
      if (!weighted) {
        const drawn = active.draw('effects', scene, camera)
        draws.base = active.draws.effects
        return drawn
      }
      if (base)
        active.draw('effects', scene, camera, source => {
          if (queues.get(source) !== 'base') return null
          draws.base++
          return source
        })
      storage ??= buffers(owner, composite)
      storage.target.setSize(width, height)
      storage.draw(renderer, () => {
        heldBytes = plan.bytes
        active.draw('effects', scene, camera, source => {
          const view = prepared.get(source)
          if (!view) return null
          draws.weighted++
          return view
        })
      })
      draws.fullscreen = 2
      if (overlay)
        active.draw('effects', scene, camera, source => {
          if (queues.get(source) !== 'overlay') return null
          draws.overlay++
          return source
        })
      return true
    }
    function result(): TransparencyResult {
      return Object.freeze({ ...plan, draws: Object.freeze(draws), heldBytes })
    }
    return { draw, result }
  }
  return {
    prepare,
    resize,
    dispose() {
      const old = storage
      storage = undefined
      heldBytes = 0
      releaseDrawResources([views, old])
    },
  }
}
