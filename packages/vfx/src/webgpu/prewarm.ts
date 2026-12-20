import { nativeBackend } from './backend.ts'
import * as T from 'three/webgpu'
import { check } from '../error.ts'
import { assertCompiled } from './compile-status.ts'
import { captureShaderBudget, shaderMeasurements } from './analysis/measure.ts'
import { captureMaterialBudget, type MaterialShaderBudget, type ShaderBudget } from '../analysis/shaders.ts'
import type { StaticResources } from './assets.ts'
import type { VfxRenderer } from './renderer.ts'

export interface WarmupOptions {
  camera: T.Camera
  scene?: T.Scene
  /** Borrowed destinations used by the host. null denotes the canvas.
   * Omitting this field uses the renderer's current destination. */
  targets?: readonly (T.RenderTarget | null)[]
  /** Union of the actual stages and native render pipelines of these targets. */
  shaderBudget?: ShaderBudget
  /** Limits per linked material over all selected destinations and slots. */
  materialBudget?: MaterialShaderBudget
  copies?: number
  stripPairs?: number
  signal?: AbortSignal
}

export function captureTargets(input: WarmupOptions['targets']) {
  if (input === undefined) return
  check(Array.isArray(input) && input.length > 0, '/prewarm/targets', 'expected one or more draw targets')
  const targets = new Set<T.RenderTarget | null>()
  for (const [i, target] of input.entries()) {
    check(
      target === null || target?.isRenderTarget === true,
      '/prewarm/targets/' + i,
      'expected a render target or null for the canvas',
    )
    targets.add(target)
  }
  return [...targets]
}

// Validation scopes belong to a device. Several runtimes (even several
// renderer instances) may share one. Keep independent devices concurrent.
const queues = new WeakMap<GPUDevice, Promise<void>>()
function exclusive<T>(device: GPUDevice, work: () => Promise<T>) {
  const result = (queues.get(device) ?? Promise.resolve()).then(work)
  const tail = result.then(
    () => {},
    () => {},
  )
  queues.set(device, tail)
  void tail.then(() => {
    if (queues.get(device) === tail) queues.delete(device)
  })
  return result
}

// In Three r187 compileAsync uses the renderer flags, whereas a draw to
// an offscreen target uses the attachment flags. Use the intended pipeline
// during warmup and return the renderer to the host even on rejection.
export async function compileTarget<R>(renderer: T.WebGPURenderer, compile: () => Promise<R>) {
  const target = renderer.getRenderTarget?.()
  const { depth, stencil } = renderer
  if (!target || (depth === target.depthBuffer && stencil === target.stencilBuffer)) return compile()
  try {
    renderer.depth = target.depthBuffer
    renderer.stencil = target.stencilBuffer
    return await compile()
  } finally {
    renderer.depth = depth
    renderer.stencil = stencil
  }
}

/** Prepare a detached renderer. Off-screen compilation must never make the
 * in-use renderer visible or consume a frame from the host simulation. */
export async function prewarmRenderer(
  fx: VfxRenderer,
  assets: StaticResources,
  renderer: T.WebGPURenderer,
  options: WarmupOptions,
) {
  check(!fx.disposed && !assets.disposed, '/prewarm', 'resources already disposed')
  check(!fx.root.parent, '/prewarm', 'prewarm a detached renderer before its first draw')
  const { copies = 1, stripPairs = 64, camera, scene, signal } = options
  const targets = captureTargets(options.targets)
  const shaderBudget = captureShaderBudget(options.shaderBudget)
  const materialBudget = captureMaterialBudget(options.materialBudget)
  check(
    Number.isSafeInteger(copies) && copies > 0 && copies <= 4096,
    '/prewarm/copies',
    'expected 1 to 4096 plays',
  )
  check(
    Number.isSafeInteger(stripPairs) && stripPairs > 0 && stripPairs <= 65536,
    '/prewarm/stripPairs',
    'expected 1 to 65536 pairs',
  )
  check(camera?.isCamera, '/prewarm/camera', 'expected a camera')
  signal?.throwIfAborted()
  const start = performance.now()
  if (!renderer.initialized) await renderer.init()
  signal?.throwIfAborted()
  const backend = nativeBackend(renderer)
  check(backend, '/renderer', 'a WebGPU backend is required')
  const device = backend.device
  return exclusive(device, () =>
    prepare(
      fx,
      assets,
      renderer,
      device,
      { copies, stripPairs, camera, scene, signal, targets, shaderBudget, materialBudget },
      start,
    ),
  )
}

async function prepare(
  fx: VfxRenderer,
  assets: StaticResources,
  renderer: T.WebGPURenderer,
  device: GPUDevice,
  options: WarmupOptions & { copies: number; stripPairs: number },
  start: number,
) {
  const { copies, stripPairs, camera, scene, signal, targets } = options
  function live() {
    signal?.throwIfAborted()
    check(!assets.disposed, '/assets', 'resources disposed during prewarm')
    check(!fx.disposed && !fx.root.parent, '/prewarm', 'expected a live detached renderer')
  }
  live()
  // Three's public counters cover all active stages on this renderer, including compute.
  const before = renderer.info?.memory?.programs
  const hidden: T.Object3D[] = [],
    objects = new Set<T.Object3D>()
  const costs = shaderMeasurements(options.shaderBudget, options.materialBudget, assets.programs)
  let meshes = 0
  const textures = new Set(assets.textures.values())
  device.pushErrorScope('validation')
  let validation: GPUError | null = null
  let particles: ReturnType<typeof fx.particles.prewarm>
  try {
    for (const t of textures) renderer.initTexture(t)
    particles = fx.particles.prewarm(copies)
    fx.ribbons.reserve(stripPairs)
    fx.trails.reserve(stripPairs)
    fx.quality.reserve(Math.min(65536, copies * (particles.groups + 8)), 2)
    fx.root.traverse(object => {
      objects.add(object)
      if (!object.visible) {
        hidden.push(object)
        object.visible = true
      }
      if (object instanceof T.Mesh) meshes++
    })
    async function compile(index: number) {
      await compileTarget(renderer, () => renderer.compileAsync(fx.root, camera, scene))
      live()
      costs.add(assertCompiled(renderer, objects, index), meshes)
    }
    if (!targets) await compile(0)
    else
      for (const [index, target] of targets.entries()) {
        live()
        const previous = renderer.getRenderTarget()
        const face = renderer.getActiveCubeFace(),
          level = renderer.getActiveMipmapLevel()
        try {
          if (target) renderer.initRenderTarget(target)
          renderer.setRenderTarget(target)
          await compile(index)
        } finally {
          renderer.setRenderTarget(previous, face, level)
        }
      }
    await device.queue.onSubmittedWorkDone()
  } finally {
    for (const object of hidden) object.visible = false
    validation = await device.popErrorScope()
  }
  live()
  check(!validation, '/prewarm', validation?.message ?? 'GPU validation error')
  const after = renderer.info?.memory?.programs
  const programs =
    Number.isFinite(before) && Number.isFinite(after) ? { before, after, delta: after - before } : null
  return {
    copies,
    stripPairs,
    meshes,
    textures: textures.size,
    ...particles,
    milliseconds: performance.now() - start,
    targets: targets?.length ?? 1,
    variants: fx.variants,
    programs,
    shaders: costs.finish(),
  }
}
export type WarmupReport = Awaited<ReturnType<typeof prewarmRenderer>>
export { exclusive as exclusivePrewarm }
