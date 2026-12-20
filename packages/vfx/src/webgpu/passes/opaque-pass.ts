import * as T from 'three/webgpu'
import { screenUV, texture } from 'three/tsl'
import { check } from '../../error.ts'
import { rendererState, type VfxPassFrame } from './stack.ts'

export interface OpaquePassContext {
  readonly renderer: T.WebGPURenderer
  readonly scene: T.Scene
  readonly camera: VfxPassFrame['camera']
  /** Read-only opaque snapshot, including device depth. */
  readonly source: T.RenderTarget
  /** Scratch target. Write the full linear RGBA image when returning true. */
  readonly target: T.RenderTarget
}

export interface OpaquePass {
  /** Synchronous, host-owned postprocess. False keeps the current snapshot. */
  render(context: OpaquePassContext): boolean
}

export function opaquePassStage(
  renderer: T.WebGPURenderer,
  pass: OpaquePass,
  source: T.RenderTarget,
  target: T.RenderTarget,
) {
  const mat = new T.NodeMaterial()
  mat.name = 'VFX opaque color replacement'
  mat.fragmentNode = texture(target.texture, screenUV)
  mat.depthTest = mat.depthWrite = mat.fog = mat.toneMapped = false
  mat.blending = T.NoBlending
  const quad = new T.QuadMesh(mat)
  function draw(scene: T.Scene, camera: VfxPassFrame['camera']) {
    const restore = rendererState(renderer)
    const destination = renderer.getOutputRenderTarget()
    const viewport = renderer.getViewport(new T.Vector4()),
      scissor = renderer.getScissor(new T.Vector4())
    const test = renderer.getScissorTest(),
      current = new T.Vector4()
    let result: boolean
    try {
      renderer.setRenderTarget(target)
      result = pass.render({ renderer, scene, camera, source, target })
      check(
        typeof result === 'boolean',
        '/scenePipeline/opaquePass/render',
        'expected a synchronous boolean result',
      )
    } finally {
      restore()
      if (renderer.getOutputRenderTarget() !== destination) renderer.setOutputRenderTarget(destination)
      if (!renderer.getViewport(current).equals(viewport)) renderer.setViewport(viewport)
      if (!renderer.getScissor(current).equals(scissor)) renderer.setScissor(scissor)
      if (renderer.getScissorTest() !== test) renderer.setScissorTest(test)
    }
    if (result) {
      // The original depth attachment stays loaded throughout replacement.
      const clear = renderer.autoClear
      renderer.autoClear = false
      try {
        quad.render(renderer)
      } finally {
        renderer.autoClear = clear
      }
    }
    return result
  }
  return { draw, dispose: () => mat.dispose() }
}
