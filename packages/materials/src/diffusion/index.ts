import * as T from 'three/webgpu'
import { captureSurface, supported, surface, type DiffusionSurface } from './capture.ts'
import { makeGather } from './gather.ts'
import { invalid, resolveDiffusion, type DiffusionProfile, type DiffusionSettings } from './profile.ts'

export { diffusionFormat, diffusionKernel, resolveDiffusion } from './profile.ts'
export type { DiffusionDefinition, DiffusionProfile, DiffusionSettings, DiffusionTap } from './profile.ts'
export type { DiffusionSurface } from './capture.ts'

export interface DiffusionFrame {
  readonly renderer: T.WebGPURenderer
  readonly scene: T.Scene
  readonly camera: T.PerspectiveCamera | T.OrthographicCamera
  readonly source: T.RenderTarget
  readonly target: T.RenderTarget
}
export interface DiffusionBinding {
  readonly definition: Required<DiffusionSurface>
  readonly disposed: boolean
  set(options: DiffusionSurface): void
  dispose(): void
}
export interface DiffusionPass {
  readonly definition: DiffusionProfile
  readonly disposed: boolean
  readonly size: number
  /** Borrowed diffuse+mask and normal+ID attachments for inspection. */
  readonly capture: T.RenderTarget
  set(options: DiffusionSettings): void
  register(material: T.Material, options?: DiffusionSurface): DiffusionBinding
  /** Returns false when no registered material was drawn. The caller then keeps source. */
  render(frame: DiffusionFrame): boolean
  dispose(): void
}

function fullSize(t: T.RenderTarget) {
  return (
    t?.isRenderTarget &&
    t.textures.length === 1 &&
    t.depth === 1 &&
    !(t.texture instanceof T.CubeTexture) &&
    !t.samples &&
    t.texture.colorSpace !== T.SRGBColorSpace &&
    !t.scissorTest &&
    t.width > 0 &&
    t.height > 0 &&
    t.viewport.x === 0 &&
    t.viewport.y === 0 &&
    t.viewport.z === t.width &&
    t.viewport.w === t.height
  )
}

function validate({ renderer, scene, camera, source, target }: DiffusionFrame, capture: T.RenderTarget) {
  const backend = renderer?.backend
  if (
    !renderer?.initialized ||
    renderer.reversedDepthBuffer ||
    renderer.logarithmicDepthBuffer ||
    !backend ||
    !('isWebGPUBackend' in backend) ||
    !backend.isWebGPUBackend
  ) {
    invalid('/renderer', renderer?.initialized, 'initialized WebGPU renderer with standard depth')
  }
  if (!scene?.isScene || scene.overrideMaterial)
    invalid('/scene', scene?.name, 'Three scene without overrideMaterial')
  if (
    !(camera instanceof T.PerspectiveCamera || camera instanceof T.OrthographicCamera) ||
    camera instanceof T.ArrayCamera ||
    renderer.xr.isPresenting
  )
    invalid('/camera', camera?.name, 'single perspective or orthographic view')
  camera.updateWorldMatrix(true, false)
  for (const matrix of [camera.projectionMatrix, camera.projectionMatrixInverse, camera.matrixWorld]) {
    if (!matrix.elements.every(v => Number.isFinite(Math.fround(v))) || matrix.determinant() === 0) {
      invalid('/camera', camera.name, 'finite and invertible camera matrices')
    }
  }
  if (
    !fullSize(source) ||
    !source.depthBuffer ||
    !source.depthTexture ||
    source.depthTexture.compareFunction != null
  ) {
    invalid(
      '/source',
      source?.texture?.name,
      'linear full-size color and non-comparison depth, single-sampled',
    )
  }
  if (!fullSize(target) || target.width !== source.width || target.height !== source.height) {
    invalid('/target', target?.texture?.name, 'linear full-size color target')
  }
  if (
    target.texture === source.texture ||
    target.depthTexture === source.depthTexture ||
    capture.textures.includes(source.texture) ||
    capture.textures.includes(target.texture) ||
    capture.depthTexture === source.depthTexture ||
    capture.depthTexture === target.depthTexture
  ) {
    invalid('/target', target.texture.name, 'distinct read and write attachments')
  }
}

function preserve(r: T.WebGPURenderer) {
  const target = r.getRenderTarget(),
    face = r.getActiveCubeFace(),
    level = r.getActiveMipmapLevel()
  const mrt = r.getMRT(),
    draw = r.getRenderObjectFunction()
  const color = r.getClearColor(new T.Color()),
    alpha = r.getClearAlpha(),
    depth = r.getClearDepth()
  const { autoClear, autoClearColor, autoClearDepth, autoClearStencil, opaque, transparent } = r
  return () => {
    r.setRenderObjectFunction(draw)
    r.setRenderTarget(target, face, level)
    r.setMRT(mrt)
    r.setClearColor(color, alpha)
    r.setClearDepth(depth)
    Object.assign(r, { autoClear, autoClearColor, autoClearDepth, autoClearStencil, opaque, transparent })
  }
}

/** One independent, retunable screen-space diffusion pass. No material cloning,
 * permanent renderer hooks, texture transfers or scene modifications. */
export function createDiffusionPass(options: DiffusionSettings = {}): DiffusionPass {
  let profile = resolveDiffusion(options)
  let disposed = false,
    busy = false
  const active = new Map<T.Material, DiffusionBinding & { tag: number }>()
  const capture = captureSurface()
  let gather: ReturnType<typeof makeGather> | undefined
  const tags = Array.from({ length: 2048 }, (_, i) => 2048 - i)
  function idle() {
    if (disposed) throw new Error('Diffusion pass disposed')
    if (busy) throw new Error('Diffusion pass is rendering')
  }
  function register(material: T.Material, options: DiffusionSurface = {}) {
    idle()
    supported(material)
    if (active.has(material)) invalid('/material', material.name, 'unique registration per material')
    let value = surface(options)
    const tag = tags.pop()
    if (!tag) invalid('/material', material.name, 'at most 2048 active materials')
    let closed = false
    function detach() {
      if (closed) return
      closed = true
      material.removeEventListener('dispose', detach)
      active.delete(material)
      tags.push(tag!)
    }
    const binding = {
      tag,
      get disposed() {
        return closed
      },
      get definition() {
        return value
      },
      set(patch: DiffusionSurface) {
        idle()
        if (closed) throw new Error('Diffusion binding disposed')
        value = surface(patch, value)
      },
      dispose() {
        if (!closed) {
          idle()
          detach()
        }
      },
    }
    material.addEventListener('dispose', detach)
    active.set(material, binding)
    return binding
  }

  function render(frame: DiffusionFrame) {
    idle()
    if (!active.size || !profile.strength) return false
    validate(frame, capture.target)
    const { renderer: r, scene, camera, source, target } = frame
    const restore = preserve(r)
    let draws = 0
    const failures: unknown[] = []
    busy = true
    try {
      capture.target.setSize(source.width, source.height)
      r.setRenderTarget(capture.target)
      r.setMRT(capture.attachments)
      r.setClearColor(0, 0)
      r.setClearDepth(1)
      r.autoClear = r.autoClearColor = r.autoClearDepth = r.autoClearStencil = true
      r.opaque = true
      r.transparent = false
      r.setRenderObjectFunction((object, owner, view, geometry, material, group, lights, clipping, pass) => {
        const binding = active.get(material)
        if (!binding || failures.length) return
        try {
          supported(material)
          if (binding.definition.mask && !geometry.hasAttribute('uv'))
            invalid('/geometry/uv', object.name, 'UV0 for the mask')
          const mist = (material as T.MeshStandardMaterial).fog ? owner.fog : null
          capture.select(binding.tag, binding.definition, mist)
          r.renderObject(object, owner, view, geometry, material, group, lights, clipping, pass)
          draws++
        } catch (error) {
          // Let the renderer close the active render pass before surfacing a host failure.
          failures.push(error)
        }
      })
      r.render(scene, camera)
      if (failures.length) throw failures[0]
      if (!draws) return false
      r.setRenderObjectFunction(null)
      r.setMRT(null)
      gather ??= makeGather(source, capture.target)
      gather.configure(source, profile)
      r.setRenderTarget(target)
      r.render(gather.scene, camera)
      return true
    } finally {
      capture.reset()
      busy = false
      restore()
    }
  }
  function dispose() {
    if (disposed) return
    idle()
    for (const binding of active.values()) binding.dispose()
    disposed = true
    try {
      gather?.dispose()
    } finally {
      capture.dispose()
    }
  }
  return {
    get disposed() {
      return disposed
    },
    get definition() {
      return profile
    },
    get size() {
      return active.size
    },
    capture: capture.target,
    register,
    render,
    dispose,
    set(patch) {
      idle()
      profile = resolveDiffusion(patch, profile)
    },
  }
}
