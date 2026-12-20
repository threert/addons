import { textureBackend } from '../backend.ts'
import * as T from 'three/webgpu'
import { check, fail } from '../../error.ts'
import { record } from '../../source.ts'
import { planVfxPasses, type VfxPassName, type VfxPassOptions } from '../../passes/index.ts'
import type { GpuParticleDepthFrame } from '../pool/types.ts'
import type { MaterialProgram } from '../program.ts'
import { copySurface, passInputs, passTarget } from './surfaces.ts'
import { decalLayer, type VfxDecalOptions } from './decals.ts'
import { motionPass } from './motion.ts'
import { deriveMaterialPass, type MaterialPass } from '../materials/passes.ts'
import { releaseDrawResources } from '../release.ts'

export * from '../../passes/index.ts'
export { distortScene } from './surfaces.ts'
export type { VfxDecal, VfxDecalOptions } from './decals.ts'

export interface VfxPassFrame {
  /** Opaque receivers and backdrop. Do not include effects sampling this capture. */
  readonly scene: T.Scene
  readonly camera: T.PerspectiveCamera | T.OrthographicCamera
  readonly depthOnly?: T.Scene
  readonly distortion?: T.Scene
  readonly effects?: T.Scene
  /** Omit for the currently bound destination. null selects the renderer output. */
  readonly target?: T.RenderTarget | null
}

/** The auxiliary material borrows the original TSL graph without mutating
 * source state, including during callbacks and render failures. */
function depthLayer(renderer: T.WebGPURenderer) {
  const views = new Map<T.Material, MaterialPass>()
  function render(scene: T.Scene, camera: T.Camera) {
    const used = new Set<T.Material>()
    renderer.setRenderObjectFunction((object, s, c, geo, material, group, lights, clip, id) => {
      let view = views.get(material)
      if (!view || view.disposed) {
        view = deriveMaterialPass(material, { kind: 'depth', renderer })
        views.set(material, view)
      }
      used.add(material)
      renderer.renderObject(object, s, c, geo, view.sync(), group, lights, clip, id)
    })
    try {
      renderer.render(scene, camera)
    } finally {
      renderer.setRenderObjectFunction(null)
    }
    for (const [material, view] of views)
      if (!used.has(material)) {
        views.delete(material)
        view.dispose()
      }
  }
  return {
    render,
    dispose() {
      const retired = [...views.values()]
      views.clear()
      releaseDrawResources(retired)
    },
  }
}

export function rendererState(r: T.WebGPURenderer) {
  const target = r.getRenderTarget(),
    face = r.getActiveCubeFace(),
    level = r.getActiveMipmapLevel()
  const mrt = r.getMRT(),
    draw = r.getRenderObjectFunction()
  const color = r.getClearColor(new T.Color()),
    alpha = r.getClearAlpha(),
    depth = r.getClearDepth()
  const { autoClear, autoClearColor, autoClearDepth, autoClearStencil, opaque, transparent, sortObjects } = r
  return () => {
    r.setRenderTarget(target, face, level)
    r.setRenderObjectFunction(draw)
    r.setMRT(mrt)
    r.setClearColor(color, alpha)
    r.setClearDepth(depth)
    Object.assign(r, {
      autoClear,
      autoClearColor,
      autoClearDepth,
      autoClearStencil,
      opaque,
      transparent,
      sortObjects,
    })
  }
}

function checkScene(scene: T.Scene, path: string) {
  function validate(object: T.Object3D, material: T.Material, i: number) {
    const at = () => path + '/objects/' + object.id + '/materials/' + i
    if (!material?.isMaterial) fail(at(), 'expected a Three material')
    if (material.alphaToCoverage)
      fail(at() + '/alphaToCoverage', 'single-sample passes require explicit coverage')
    if (material.stencilWrite) fail(at() + '/stencilWrite', 'pass targets have no stencil attachment')
    if (
      material instanceof T.NodeMaterial &&
      (material.mrtNode || (material.fragmentNode && 'isOutputStructNode' in material.fragmentNode))
    )
      fail(at() + '/mrtNode', 'expected a single color output')
  }
  scene.traverseVisible(object => {
    if (!('material' in object) || !object.material) return
    const material = object.material as T.Material | T.Material[]
    if (Array.isArray(material)) material.forEach((m, i) => validate(object, m, i))
    else validate(object, material, 0)
  })
}

function releaseOnLoss(device: GPUDevice, owner: { dispose(): void }) {
  const weak = new WeakRef(owner)
  void device.lost.then(() => weak.deref()?.dispose())
}

type RoutedDraw = (
  stage: 'scene' | 'distortion' | 'effects',
  scene: T.Scene,
  camera: VfxPassFrame['camera'],
) => boolean

/** A single-view pass stack over ordinary Three scenes. The host advances
 * VfxRuntime exactly once before render() and owns the output and all scenes. */
export function createVfxPasses(renderer: T.WebGPURenderer, options: VfxPassOptions = {}) {
  return buildPassStack(renderer, options)
}

/** Internal scheduling hook. The original multi-scene interface and the
 * single-scene pipeline share attachments, validation and state restoration. */
export function buildPassStack(renderer: T.WebGPURenderer, options: VfxPassOptions, route?: RoutedDraw) {
  const plan = planVfxPasses(options)
  const path = '/passes'
  check(renderer?.initialized, path + '/renderer', 'initialize the WebGPU renderer first')
  const access = textureBackend(renderer)
  check(access, path + '/renderer', 'a WebGPU backend with texture access is required')
  check(
    !renderer.logarithmicDepthBuffer && !renderer.reversedDepthBuffer,
    path + '/renderer',
    'expected standard WebGPU depth in [0,1]',
  )
  const backend = access,
    limit = backend.device.limits.maxTextureDimension2D
  const sceneTarget = passTarget('scene'),
    compositeTarget = passTarget('composite')
  const inputs = Object.freeze({
    ...passInputs(sceneTarget),
    ...(plan.options.particleMotion && { particleMotion: true }),
  })
  const copy = copySurface(sceneTarget),
    output = copySurface(compositeTarget)
  const decals = plan.options.decals ? decalLayer(sceneTarget, inputs, idle) : undefined
  const depth = plan.options.depthOnly ? depthLayer(renderer) : undefined
  const motion = plan.options.motionVectors
    ? motionPass(renderer, plan.requirements.particleHistoryBudget)
    : undefined
  const targets = [sceneTarget, compositeTarget, ...(motion?.slots ?? [])]
  let disposed = false,
    busy = false,
    frames = 0
  let viewProjection: readonly number[] | undefined
  function idle() {
    check(!disposed, path, 'pass stack disposed')
    check(!busy, path, 'cannot change or render a pass stack during a frame')
  }
  function resetHistory() {
    idle()
    motion?.reset()
    viewProjection = undefined
  }
  function setSize(width: number, height: number) {
    idle()
    for (const [key, value] of [
      ['width', width],
      ['height', height],
    ] as const)
      check(
        Number.isSafeInteger(value) && value >= 1 && value <= limit,
        path + '/' + key,
        'expected an integer from 1 to ' + limit,
      )
    if (targets.every(t => t.width === width && t.height === height)) return
    resetHistory()
    for (const target of targets) target.setSize(width, height)
  }

  function createDecal(program: MaterialProgram, options?: VfxDecalOptions) {
    idle()
    check(decals, path + '/decals', 'enable decals in the pass plan')
    return decals.create(program, options)
  }

  /** The last complete opaque frame. Borrowed until resize, render or disposal. */
  function depthFrame(): GpuParticleDepthFrame {
    idle()
    check(viewProjection, path + '/sceneDepth', 'render a complete frame before sampling depth')
    const texture = backend.get(sceneTarget.depthTexture!).texture
    check(
      texture &&
        texture.sampleCount === 1 &&
        texture.width === sceneTarget.width &&
        texture.height === sceneTarget.height,
      path + '/sceneDepth',
      'scene depth allocation unavailable',
    )
    check(
      texture.width >= 2 && texture.height >= 2,
      path + '/sceneDepth',
      'particle depth needs a target at least 2 by 2',
    )
    return { texture, viewProjection, clearDepth: 1 }
  }

  function render(frame: VfxPassFrame) {
    idle()
    const at = '/frame'
    record(frame as unknown, at, ['scene', 'camera', 'depthOnly', 'distortion', 'effects', 'target'])
    check(renderer.initialized, path + '/renderer', 'renderer is no longer initialized')
    const { scene, camera, effects, distortion, target = renderer.getRenderTarget() } = frame
    check(
      camera instanceof T.PerspectiveCamera || camera instanceof T.OrthographicCamera,
      at + '/camera',
      'expected a perspective or orthographic camera',
    )
    check(
      !(camera instanceof T.ArrayCamera) && !renderer.xr.isPresenting,
      at + '/camera',
      'expected a single view',
    )
    camera.updateWorldMatrix(true, false)
    for (const matrix of [camera.projectionMatrix, camera.matrixWorld]) {
      check(
        matrix.elements.every(v => Number.isFinite(Math.fround(v))) && matrix.determinant() !== 0,
        at + '/camera',
        'expected finite, invertible camera matrices',
      )
    }
    const scenes = new Set<T.Scene>()
    for (const key of ['scene', 'depthOnly', 'distortion', 'effects'] as const) {
      const value = frame[key],
        p = at + '/' + key
      if (key === 'depthOnly' || key === 'distortion') {
        check(plan.options[key] || value === undefined, p, 'pass is disabled')
        if (!plan.options[key]) continue
      }
      if (key === 'effects' && value === undefined) continue
      check(value instanceof T.Scene, p, 'expected a Three scene')
      check(!scenes.has(value), p, 'use a distinct scene per pass')
      scenes.add(value)
      check(!value.overrideMaterial, p + '/overrideMaterial', 'pass draws require original materials')
      if (key !== 'scene')
        check(!value.background && !value.backgroundNode, p + '/background', 'expected no overlay background')
      checkScene(value, p)
    }
    const dest = at + '/target'
    check(target === null || target instanceof T.RenderTarget, dest, 'expected a render target or null')
    check(
      frame.target !== undefined || (!renderer.getActiveCubeFace() && !renderer.getActiveMipmapLevel()),
      dest,
      'expected a base-level 2D destination',
    )
    const destination = target ?? renderer.getOutputRenderTarget()
    if (destination) {
      check(
        !targets.some(
          t =>
            t === destination ||
            t.texture === destination.texture ||
            t.depthTexture === destination.depthTexture,
        ),
        dest,
        'input and output attachments cannot alias',
      )
      check(
        destination.textures.length === 1 &&
          destination.depth === 1 &&
          !(destination.texture instanceof T.CubeTexture),
        dest,
        'expected a single 2D color target',
      )
      const v = destination.viewport
      check(
        !destination.scissorTest &&
          v.x === 0 &&
          v.y === 0 &&
          v.z === destination.width &&
          v.w === destination.height,
        dest,
        'expected a full target viewport',
      )
    } else {
      const v = renderer.getViewport(new T.Vector4()),
        size = renderer.getSize(new T.Vector2())
      check(
        !renderer.getScissorTest() && v.x === 0 && v.y === 0 && v.z === size.width && v.w === size.height,
        dest,
        'expected a full canvas viewport',
      )
    }
    const size = destination ?? renderer.getDrawingBufferSize(new T.Vector2())
    setSize(size.width, size.height)
    const restore = rendererState(renderer)
    const draws: { scene: T.Scene; forceDepth?: boolean }[] = []
    const steps: VfxPassName[] = []
    let vectors: ReturnType<NonNullable<typeof motion>['render']> | undefined
    const projection = new T.Matrix4()
    busy = true
    viewProjection = undefined
    try {
      try {
        decals?.prepare()
        renderer.setMRT(null)
        renderer.setRenderObjectFunction(null)
        renderer.setClearDepth(1)
        renderer.opaque = renderer.transparent = true
        renderer.autoClearColor = renderer.autoClearDepth = renderer.autoClearStencil = true
        for (const { name } of plan.steps) {
          switch (name) {
            case 'scene':
              renderer.setRenderTarget(sceneTarget)
              renderer.autoClear = true
              if (route) route('scene', scene, camera)
              else renderer.render(scene, camera)
              projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
              draws.push({ scene })
              break
            case 'copy':
              renderer.setRenderTarget(compositeTarget)
              copy.render(renderer)
              renderer.autoClear = false
              break
            case 'depthOnly':
              depth!.render(frame.depthOnly!, camera)
              draws.push({ scene: frame.depthOnly!, forceDepth: true })
              break
            case 'decals':
              if (!decals!.scene.children.length) continue
              renderer.render(decals!.scene, camera)
              break
            case 'distortion':
              if (route) {
                if (!route('distortion', distortion!, camera)) continue
              } else renderer.render(distortion!, camera)
              draws.push({ scene: distortion! })
              break
            case 'effects':
              if (!effects) continue
              if (route) {
                if (!route('effects', effects, camera)) continue
              } else renderer.render(effects, camera)
              draws.push({ scene: effects })
              break
            case 'motionVectors':
              vectors = motion!.render(camera, draws)
              break
            case 'output':
              renderer.setRenderTarget(target)
              renderer.autoClear = true
              output.render(renderer)
              break
          }
          steps.push(name)
        }
      } finally {
        restore()
      }
      motion?.commit(camera)
      viewProjection = Object.freeze([...projection.elements])
      return { frame: ++frames, width: size.width, height: size.height, steps, motion: vectors }
    } catch (error) {
      motion?.reset()
      throw error
    } finally {
      busy = false
    }
  }

  function dispose() {
    if (disposed) return
    idle()
    disposed = true
    viewProjection = undefined
    const errors: unknown[] = []
    for (const resource of [decals, depth, motion, output, copy, compositeTarget, sceneTarget]) {
      try {
        resource?.dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Failed to release VFX pass resources')
  }

  const stack = {
    plan,
    sceneTarget,
    compositeTarget,
    inputs,
    setSize,
    render,
    createDecal,
    depthFrame,
    resetHistory,
    dispose,
    get disposed() {
      return disposed
    },
  }
  releaseOnLoss(backend.device, stack)
  return stack
}
export type VfxPasses = ReturnType<typeof createVfxPasses>
export type VfxPassResult = ReturnType<VfxPasses['render']>
