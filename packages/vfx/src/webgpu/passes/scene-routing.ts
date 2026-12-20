import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { linkedMaterialId } from '../material-view.ts'
import type { MaterialProgram } from '../program.ts'
import type { VfxPassFrame } from './stack.ts'
import { checkSurface } from './scene-surface.ts'
import { hasTransmission, registerTransmission } from './transmission.ts'
import type { passInputs } from './surfaces.ts'

export type SceneStage = 'opaque' | 'distortion' | 'effects'
type Spec = MaterialProgram['spec']
interface Binding {
  owner: object
  spec: Spec
  disposed: boolean
}
const programs = new WeakMap<T.Material, Binding>()
const attachments = new WeakMap<T.Texture, { owner: object; writable: boolean }>()

export function registerSurface(owner: object, mat: T.Material, spec: Spec, release: () => void) {
  const binding = { owner, spec, disposed: false }
  programs.set(mat, binding)
  function dispose() {
    binding.disposed = true
    mat.removeEventListener('dispose', dispose)
    release()
  }
  mat.addEventListener('dispose', dispose)
}

export function registerTarget(owner: object, target: T.RenderTarget, writable: boolean) {
  const state = { owner, writable }
  for (const attachment of target.textures) attachments.set(attachment, state)
  attachments.set(target.depthTexture!, state)
}

export function registerTargets(owner: object, snapshot: T.RenderTarget, composite: T.RenderTarget) {
  registerTarget(owner, snapshot, false)
  registerTarget(owner, composite, true)
}

/** Deferred TSL functions can close over a sampler without exposing it in
 * the material's initial graph. Check the native destination again when
 * Three updates the sampled node, before encoding the affected draw. */
export function checkedInputs(
  owner: object,
  renderer: T.WebGPURenderer,
  source: ReturnType<typeof passInputs>,
  live: () => boolean,
  depth: T.DepthTexture,
) {
  function validate(frame: { renderer: unknown }) {
    check(live(), '/scenePipeline/inputs', 'pipeline disposed')
    check(frame.renderer === renderer, '/scenePipeline/inputs', 'capture belongs to another renderer')
    const target = renderer.getRenderTarget() ?? renderer.getOutputRenderTarget()
    if (!target) return
    for (const texture of [target.texture, target.depthTexture]) {
      if (!texture) continue
      const resource = attachments.get(texture)
      check(
        !resource || (resource.owner === owner && resource.writable),
        '/scenePipeline/inputs',
        'route the reader after its own opaque capture',
      )
    }
  }
  const inputs = Object.freeze({
    sceneColor: (q: T.Node<'vec2'>) => source.sceneColor(q).onRenderUpdate(validate),
    sampleSceneDepth: (q: T.Node<'vec2'>) => source.sampleSceneDepth(q).onRenderUpdate(validate),
  })
  registerTransmission(inputs, depth)
  return inputs
}

/** Inspect exposed Three textures, including explicit TSL texture nodes.
 * Arbitrary deferred shader functions must use route() or a declared program
 * when their resource dependencies are hidden from the object graph. */
function readsSnapshot(values: unknown[], owner: object, at: string) {
  let sampled = false
  const seen = new Set<T.Node>()
  function visit(value: unknown) {
    if (value instanceof T.Texture) {
      const resource = attachments.get(value)
      if (!resource) return
      check(resource.owner === owner, at, 'scene input belongs to a different pipeline')
      check(!resource.writable, at, 'cannot sample a writable composite attachment')
      sampled = true
    } else if (value && typeof value === 'object' && 'isNode' in value && value.isNode) {
      const node = value as T.Node
      if (seen.has(node)) return
      seen.add(node)
      if ('isTextureNode' in node && node.isTextureNode && 'value' in node) visit(node.value)
      for (const child of node.getChildren()) visit(child)
    }
  }
  for (const value of values) visit(value)
  return sampled
}

export function sceneRoutes(owner: object, idle: () => void) {
  let routes = new WeakMap<T.Object3D, { stage: SceneStage }>()
  function route(root: T.Object3D, stage: SceneStage) {
    idle()
    check(root instanceof T.Object3D, '/route/root', 'expected a Three object')
    check(
      stage === 'opaque' || stage === 'distortion' || stage === 'effects',
      '/route/stage',
      'expected opaque, distortion or effects',
    )
    const entry = { stage }
    routes.set(root, entry)
    return () => {
      if (routes.get(root) !== entry) return
      idle()
      routes.delete(root)
    }
  }
  function prepare(source: T.Scene, camera?: T.Camera) {
    const stages = new Map<T.Object3D, Map<T.Material, SceneStage>>()
    const used = new Set<SceneStage>()
    const materials = new Map<T.Material, SceneStage>()
    check(
      !readsSnapshot(
        [source.background, source.backgroundNode, source.environment, source.environmentNode],
        owner,
        '/frame/scene/background',
      ),
      '/frame/scene/background',
      'background and environment cannot sample the frame being captured',
    )
    function classify(mat: T.Material, at: string) {
      const binding = programs.get(mat)
      if (binding) {
        check(!binding.disposed, at, 'disposed scene material')
        check(binding.owner === owner, at, 'material belongs to a different pipeline')
      }
      const r = binding?.spec.requirements
      const transmission = hasTransmission(mat) || r?.lighting === 'transmission'
      // All VFX-generated draws are overlays, including opaque meshes. They
      // keep this identity through pool fallback and library replacement.
      if (!binding && linkedMaterialId(mat)) return 'effects'
      const sampled = readsSnapshot(Object.values(mat), owner, at) || r?.sceneColor || r?.sceneDepth
      if (binding?.spec.domain === 'distortion') return 'distortion'
      return sampled || mat.transparent || transmission ? 'effects' : 'opaque'
    }
    source.traverseVisible(object => {
      // Three normally switches LOD children during projection, after our
      // visibility walk. Select the same child before scheduling this frame.
      if (camera?.isCamera) {
        if (!object.layers.test(camera.layers)) return
        if (object instanceof T.LOD && object.autoUpdate) {
          camera.updateWorldMatrix(true, false)
          object.updateWorldMatrix(true, false)
          object.update(camera)
        }
      }
      // A recorded bundle can replay without the per-draw callback on
      // subsequent stages or frames. It cannot be split at capture time.
      check(
        !('isBundleGroup' in object && object.isBundleGroup),
        '/frame/scene/objects/' + object.id,
        'a render bundle cannot be filtered per draw, use a regular Three group',
      )
      if (!('material' in object) || !object.material) return
      const list = Array.isArray(object.material) ? object.material : [object.material]
      const entries = new Map<T.Material, SceneStage>()
      let route: { stage: SceneStage } | undefined
      for (let p: T.Object3D | null = object; p && !route; p = p.parent) route = routes.get(p)
      for (const [i, mat] of list.entries()) {
        const at = '/frame/scene/objects/' + object.id + '/materials/' + i
        check(mat?.isMaterial, at, 'expected a Three material')
        if (!mat.visible) continue
        const natural = materials.get(mat) ?? classify(mat, at)
        materials.set(mat, natural)
        const stage = route?.stage ?? natural
        check(
          stage !== 'opaque' || natural === 'opaque',
          at,
          'the opaque snapshot cannot include a scene reader or transparent draw',
        )
        const binding = programs.get(mat)
        if (binding && object instanceof T.Mesh) checkSurface(binding.spec, object.geometry)
        entries.set(mat, stage)
        used.add(stage)
      }
      stages.set(object, entries)
    })
    return { stages, used }
  }
  return {
    route,
    prepare,
    dispose() {
      routes = new WeakMap()
    },
  }
}
export type Schedule = ReturnType<ReturnType<typeof sceneRoutes>['prepare']>

/** Overlay scenes borrow the root children only during native traversal.
 * Their real parents, world transforms, visibility and layers stay intact.
 * The source background and scene callbacks run only during capture. */
function borrow(scene: T.Scene, source: T.Scene) {
  const first = scene.children.length
  scene.matrixWorldAutoUpdate = false
  scene.matrixWorld.copy(source.matrixWorld)
  scene.environment = source.environment
  scene.environmentNode = source.environmentNode
  scene.environmentIntensity = source.environmentIntensity
  scene.environmentRotation.copy(source.environmentRotation)
  scene.fog = source.fog
  scene.fogNode = source.fogNode
  for (const child of source.children) scene.children.push(child)
  return () => {
    scene.children.length = first
    scene.environment = scene.environmentNode = scene.fog = scene.fogNode = null
  }
}

export function sceneDraw(renderer: T.WebGPURenderer, source: T.Scene, plan: Schedule) {
  const draws = { opaque: 0, distortion: 0, effects: 0 }
  function draw(
    name: 'scene' | 'distortion' | 'effects',
    scene: T.Scene,
    camera: VfxPassFrame['camera'],
    select?: (material: T.Material) => T.Material | null,
  ) {
    const stage = name === 'scene' ? 'opaque' : name
    const capture = stage === 'opaque'
    if (
      !capture &&
      !plan.used.has(stage) &&
      !scene.children.some(o => o.visible && o.layers.test(camera.layers))
    )
      return false
    const restore = capture ? undefined : borrow(scene, source)
    const prev = renderer.getRenderObjectFunction(),
      sort = renderer.sortObjects
    const failures: unknown[] = []
    try {
      if (!capture) renderer.sortObjects = true
      renderer.setRenderObjectFunction((object, s, c, geometry, material, group, lights, clip, id) => {
        if (failures.length) return
        // Finish the native render pass even if a host draw callback fails.
        try {
          if (s === scene) {
            const expected = plan.stages.get(object)?.get(material)
            // Native skyboxes have no parent. The only private overlay
            // children are the fullscreen lenses owned by this pipeline.
            const implicit = capture ? object.parent === null : object.parent === scene
            if (expected ? expected !== stage : !implicit) return
            if (select) {
              const selected = select(material)
              if (!selected) return
              material = selected
            }
            draws[stage]++
          }
          renderer.renderObject(object, s, c, geometry, material, group, lights, clip, id)
        } catch (error) {
          failures.push(error)
        }
      })
      renderer.render(scene, camera)
      if (failures.length) throw failures[0]
      return true
    } finally {
      renderer.setRenderObjectFunction(prev)
      renderer.sortObjects = sort
      restore?.()
    }
  }
  return { draw, draws }
}
