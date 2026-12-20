import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { record } from '../../source.ts'
import { nativeBackend } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'
import type { MaterialProgram } from '../program.ts'
import { buildPassStack, type VfxDecalOptions, type VfxPassFrame } from './stack.ts'
import { checkedInputs, registerSurface, registerTargets, sceneDraw, sceneRoutes } from './scene-routing.ts'
import { surfaceMaterial, type SceneSurfaceOptions } from './scene-surface.ts'
import { opaquePassStage, type OpaquePass } from './opaque-pass.ts'
import {
  checkTransparencyMode,
  transparencySettings,
  type TransparencyMode,
  type TransparencyOptions,
} from './transparency-plan.ts'
import { transparencyStage, type TransparencyResult } from './transparency.ts'
import {
  createLens,
  type SceneDistortion,
  type SceneDistortionContext,
  type SceneDistortionOptions,
  type SceneDistortionSample,
} from './scene-distortion.ts'

export type { SceneStage } from './scene-routing.ts'
export type { OpaquePass, OpaquePassContext } from './opaque-pass.ts'
export {
  planTransparency,
  type TransparencyMode,
  type TransparencyOptions,
  type TransparencyPlan,
  type TransparencyFallbackReason,
} from './transparency-plan.ts'
export type { TransparencyResult } from './transparency.ts'
export interface ScenePipelineOptions {
  readonly opaquePass?: OpaquePass
  readonly transparency?: TransparencyOptions
}
export type { SceneSurfaceOptions } from './scene-surface.ts'
export type {
  SceneDistortion,
  SceneDistortionContext,
  SceneDistortionOptions,
  SceneDistortionSample,
} from './scene-distortion.ts'
export type SceneFrame = Pick<VfxPassFrame, 'scene' | 'camera' | 'target'> & {
  readonly transparency?: TransparencyMode
}
export type SceneDecalOptions = VfxDecalOptions

/** A single full viewport. Add ordinary meshes and VFX roots to the same
 * scene, update each runtime once, then call render(). Inputs always refer
 * to the current frame's immutable opaque color and depth. */
export function createScenePipeline(renderer: T.WebGPURenderer, options: ScenePipelineOptions = {}) {
  record(options as unknown, '/scenePipeline', ['opaquePass', 'transparency'])
  const settings = transparencySettings(options.transparency)
  const pass = options.opaquePass
  check(
    pass === undefined || typeof pass?.render === 'function',
    '/scenePipeline/opaquePass',
    'expected a render method',
  )
  const owner = {},
    distortion = new T.Scene(),
    effects = new T.Scene()
  const materials = new Set<T.NodeMaterial>(),
    lenses = new Set<SceneDistortion>()
  type Active = {
    routed: ReturnType<typeof sceneDraw>
    schedule: ReturnType<typeof routing.prepare>
    mode: TransparencyMode
    effects?: ReturnType<typeof transparent.prepare>
    replaced: boolean
  }
  let disposed = false,
    busy = false,
    active: Active | undefined,
    last: TransparencyResult | undefined
  const stack = buildPassStack(renderer, { decals: true, distortion: true }, (stage, scene, camera) => {
    const frame = active!
    if (stage === 'scene') frame.effects = transparent.prepare(frame.schedule, frame.mode)
    if (stage === 'effects') return frame.effects!.draw(frame.routed, scene, camera)
    const drawn = frame.routed.draw(stage, scene, camera)
    if (stage === 'scene' && opaque) frame.replaced = opaque.draw(scene, camera)
    return drawn
  })
  const opaque = pass && opaquePassStage(renderer, pass, stack.sceneTarget, stack.compositeTarget)
  const transparent = transparencyStage(owner, renderer, stack.compositeTarget, settings)
  registerTargets(owner, stack.sceneTarget, stack.compositeTarget)
  const inputs = checkedInputs(
    owner,
    renderer,
    stack.inputs,
    () => !disposed && !stack.disposed,
    stack.sceneTarget.depthTexture!,
  )
  const routing = sceneRoutes(owner, idle)
  function idle() {
    check(!disposed && !stack.disposed, '/scenePipeline', 'pipeline disposed')
    check(!busy, '/scenePipeline', 'cannot mutate or reenter a running scene pipeline')
  }
  function make(program: MaterialProgram, options: SceneSurfaceOptions, geometry?: T.BufferGeometry) {
    idle()
    const value = surfaceMaterial(program, options, inputs, geometry)
    const { mat, spec } = value
    try {
      idle()
      materials.add(mat)
      registerSurface(owner, mat, spec, () => materials.delete(mat))
      return value
    } catch (error) {
      return releaseDrawResources([mat], error)
    }
  }
  function createMaterial(program: MaterialProgram, options: SceneSurfaceOptions = {}) {
    return make(program, options).mat
  }
  function createMesh<G extends T.BufferGeometry>(
    geometry: G,
    program: MaterialProgram,
    options: SceneSurfaceOptions = {},
  ) {
    check(geometry?.isBufferGeometry, '/surface/geometry', 'expected a Three geometry')
    const { mat, spec } = make(program, options, geometry)
    try {
      const mesh = new T.Mesh(geometry, mat)
      mesh.renderOrder = spec.render.queue
      if (spec.render.displacement) mesh.frustumCulled = false
      return mesh
    } catch (error) {
      return releaseDrawResources([mat], error)
    }
  }
  function createDistortion(
    lens: (context: SceneDistortionContext) => SceneDistortionSample,
    options: SceneDistortionOptions = {},
  ) {
    idle()
    const handle = createLens(stack.sceneTarget, inputs, distortion, lens, options, idle, item =>
      lenses.delete(item),
    )
    lenses.add(handle)
    return handle
  }
  function createDecal(program: MaterialProgram, options: SceneDecalOptions = {}) {
    idle()
    record(options as unknown, '/decal')
    return stack.createDecal(program, { ...options, minimumFacing: options.minimumFacing ?? 0 })
  }
  function render(frame: SceneFrame) {
    idle()
    record(frame as unknown, '/frame', ['scene', 'camera', 'target', 'transparency'])
    const { transparency: mode, ...base } = frame
    if (mode !== undefined) checkTransparencyMode(mode, '/frame/transparency')
    check(frame.scene instanceof T.Scene, '/frame/scene', 'expected a Three scene')
    busy = true
    try {
      const schedule = routing.prepare(frame.scene, frame.camera)
      active = {
        routed: sceneDraw(renderer, frame.scene, schedule),
        schedule,
        mode: mode ?? settings.mode,
        replaced: false,
      }
      last = undefined
      const result = stack.render({ ...base, distortion, effects })
      last = active.effects!.result()
      return { ...result, draws: active.routed.draws, opaquePass: active.replaced, transparency: last }
    } finally {
      active = undefined
      busy = false
    }
  }
  function setSize(width: number, height: number) {
    idle()
    stack.setSize(width, height)
    transparent.resize(width, height)
    if (last && (last.width !== width || last.height !== height)) last = undefined
  }
  /** Real submissions to a host-supplied scratch destination. No simulation step. */
  function prewarm(frame: Pick<SceneFrame, 'scene' | 'camera'> & { readonly target: T.RenderTarget }) {
    idle()
    record(frame as unknown, '/frame', ['scene', 'camera', 'target'])
    check(
      frame?.target instanceof T.RenderTarget,
      '/frame/target',
      'prewarm requires a scratch render target',
    )
    const weighted = render({ ...frame, transparency: 'weighted' })
    const sorted = render({ ...frame, transparency: 'sorted' })
    return { sorted, weighted }
  }
  function dispose() {
    if (disposed) return
    check(!busy, '/scenePipeline', 'cannot dispose during rendering')
    disposed = true
    last = undefined
    const resources = [
      routing,
      opaque,
      transparent,
      ...Array.from(lenses, x => x.mesh.material),
      ...materials,
      stack,
    ]
    lenses.clear()
    materials.clear()
    releaseDrawResources(resources)
  }
  const pipeline = {
    sceneTarget: stack.sceneTarget,
    compositeTarget: stack.compositeTarget,
    inputs,
    plan: stack.plan,
    route: routing.route,
    createMesh,
    createMaterial,
    createDecal,
    createDistortion,
    render,
    setSize,
    prewarm,
    get transparency() {
      return last
    },
    depthFrame: stack.depthFrame,
    dispose,
    get disposed() {
      return disposed || stack.disposed
    },
  }
  const weak = new WeakRef(pipeline)
  void nativeBackend(renderer)!.device.lost.then(() => weak.deref()?.dispose())
  return pipeline
}
export type ScenePipeline = ReturnType<typeof createScenePipeline>
export type SceneFrameResult = ReturnType<ScenePipeline['render']>
