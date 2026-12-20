import type * as T from 'three/webgpu'
import { check } from '../error.ts'

// Three r187 resolves compileAsync even for failed pipelines. Its inner error
// scope consumes the device error and draw() silently skips these objects.
// Isolate the r187 cache inspection here. Never wrap the host's WebGPU methods,
// intercept its console or treat an unrelated scene's failure as our own.
type CompiledContext = { textures: T.Texture[] | null }
type CompiledDraw = {
  object: T.Object3D
  material: T.Material
  context?: CompiledContext
  pipeline?: { vertexProgram: CompiledStage; fragmentProgram: CompiledStage }
}
export type CompiledStage = { code: string; stage: 'vertex' | 'fragment' }
type CompileStatus = {
  isWebGPURenderer?: boolean
  _isDeviceLost?: boolean
  _objects?: { _renderObjects?: Set<CompiledDraw> }
  _frameBufferTargets?: Map<object, T.RenderTarget>
  needsFrameBufferTarget: boolean
  getOutputRenderTarget(): T.RenderTarget | null
  getCanvasTarget(): object
  backend: {
    get(handle: object): { pipeline?: object; error?: boolean }
    utils?: {
      getCurrentColorFormats(context: CompiledContext): string[]
      getCurrentDepthStencilFormat(context: CompiledContext): string | undefined
      getSampleCountRenderContext(context: CompiledContext): number
    }
  }
}

// Three uses the color conversion target when compiling for a canvas. The
// context stores that target's actual attachment array, including on a cache
// hit. Match by identity to exclude draws cached for a previous destination.
function destination(renderer: T.WebGPURenderer, native: CompileStatus, path: string) {
  const requested = renderer.getRenderTarget(),
    output = native.getOutputRenderTarget()
  let target = requested ?? output
  if (!requested && native.needsFrameBufferTarget) {
    const frame = native._frameBufferTargets?.get(output ?? native.getCanvasTarget())
    check(frame, path, 'cannot identify the compiled WebGPU color conversion target')
    target = frame
  }
  const level = renderer.getActiveMipmapLevel()
  const width = target?.width ?? renderer.domElement.width,
    height = target?.height ?? renderer.domElement.height
  return {
    kind: requested || output ? ('target' as const) : ('canvas' as const),
    width: Math.max(1, width >> level),
    height: Math.max(1, height >> level),
    samples: (target?.samples ?? renderer.samples) || 1,
    textures: target?.textures ?? null,
  }
}

export function assertCompiled(renderer: T.WebGPURenderer, objects: ReadonlySet<T.Object3D>, index: number) {
  const native = renderer as unknown as CompileStatus
  const path = '/prewarm/targets/' + index
  check(!native._isDeviceLost, path, 'WebGPU device lost during prewarm')
  const draws = native._objects?._renderObjects
  // Headless structural renderers may model the device without a Three cache.
  check(
    !native.isWebGPURenderer || draws instanceof Set,
    path,
    'cannot inspect WebGPU pipeline status on this Three.js version',
  )
  if (!draws) return null
  const target = native.isWebGPURenderer ? destination(renderer, native, path) : null
  let matched: CompiledContext | undefined
  const compiled: {
    object: T.Object3D
    material: T.Material
    handle: object
    vertex: CompiledStage
    fragment: CompiledStage
  }[] = []
  for (const { object, material, pipeline, context } of draws) {
    if (!objects.has(object)) continue
    const result = pipeline && native.backend.get(pipeline)
    check(
      result?.pipeline && !result.error,
      path,
      'render pipeline failed for ' + (material.name || object.name || material.type),
    )
    if (target && context?.textures !== target.textures) continue
    if (target) {
      matched = context
      const vertex = pipeline?.vertexProgram,
        fragment = pipeline?.fragmentProgram
      check(
        vertex?.stage === 'vertex' && vertex.code && fragment?.stage === 'fragment' && fragment.code,
        path,
        'cannot inspect the compiled vertex and fragment stages on this Three.js version',
      )
      compiled.push({ object, material, handle: result.pipeline, vertex, fragment })
    }
  }
  if (!target) return null
  const { kind, width, height } = target
  const utils = native.backend.utils
  // A request for 2x MSAA, for example, becomes 1x on Three's WebGPU
  // backend. Use the same effective formats and counts as its pipeline.
  const samples = matched && utils ? utils.getSampleCountRenderContext(matched) : target.samples
  const colorFormats = matched && utils ? [...utils.getCurrentColorFormats(matched)] : []
  const depthStencilFormat = matched && utils ? (utils.getCurrentDepthStencilFormat(matched) ?? null) : null
  return { compiled, description: { kind, width, height, samples, colorFormats, depthStencilFormat } }
}
