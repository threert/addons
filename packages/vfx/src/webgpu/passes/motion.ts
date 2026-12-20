import * as T from 'three/webgpu'
import { positionLocal, screenUV, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { deriveMaterialPass, type MaterialPass } from '../materials/passes.ts'
import { releaseDrawResources } from '../release.ts'
import { passTarget } from './surfaces.ts'
import { particleHistories, type ParticleHistory } from './atlas.ts'

type Draw = NonNullable<ReturnType<T.WebGPURenderer['getRenderObjectFunction']>>
type Pose = { clip: T.Matrix4; geometry: T.BufferGeometry; position: unknown; version: number; frame: number }
type Coverage = 'alpha' | 'rgba' | undefined
type Variant = {
  pass: MaterialPass
  previous: ReturnType<typeof reproject>['previous']
  used: number
  coverage: Coverage
}

function reproject(old: T.Node<'vec4'>, depth: T.Texture, valid: T.Node<'float'>) {
  const ndc = old.xyz.div(old.w.max(1e-7))
  const q = ndc.xy.mul(vec2(0.5, -0.5)).add(0.5)
  const previous = texture(depth, q)
  previous.mergeable = false
  // Compare against the previous visible depth, including cutouts. Allow a
  // half-pixel reprojection error on sloping triangles and float rounding.
  const slope = ndc.z.fwidth().mul(0.5).add(2e-6)
  const visible = valid
    .greaterThan(0)
    .and(old.w.greaterThan(1e-7))
    .and(ndc.x.abs().lessThan(1))
    .and(ndc.y.abs().lessThan(1))
    .and(ndc.z.greaterThanEqual(0))
    .and(ndc.z.lessThan(1))
    .and(previous.r.lessThan(1))
    .and(ndc.z.sub(previous.r).abs().lessThanEqual(slope))
  return { previous, velocity: vec3(visible.select(screenUV.sub(q), vec2(0)), visible.select(1, 0)) }
}

/** History belongs to one stack, independent of Three's requestAnimationFrame ID.
 * Slots only swap after presentation succeeds. Invalid vectors remain zero and
 * still occlude objects behind unsupported or freshly-visible geometry. */
export function motionPass(renderer: T.WebGPURenderer, budget: number) {
  const slots = [passTarget('motion A'), passTarget('motion B')]
  const particles = budget ? particleHistories(renderer, budget) : undefined
  let poses = new WeakMap<T.Object3D, Pose>(),
    next = new WeakMap<T.Object3D, Pose>()
  let camera: T.Camera | undefined,
    frame = 0,
    write = 0
  const variants = new Map<T.Material | ParticleHistory, Variant>()
  const matrix = uniform(new T.Matrix4()),
    valid = uniform(0)
  const rigidClip = matrix.mul(vec4(positionLocal, 1))

  function variant(src: T.Material, history?: ParticleHistory, coverage?: Coverage) {
    const key = history ?? src
    let v = variants.get(key)
    if (!v || v.pass.disposed || v.coverage !== coverage) {
      const { previous, velocity } = reproject(
        history?.clip ?? rigidClip,
        slots[1 - write].depthTexture!,
        valid,
      )
      const pass = deriveMaterialPass(src, {
        kind: 'velocity',
        renderer,
        velocity,
        velocityCoverage: coverage,
      })
      v?.pass.dispose()
      v = { previous, pass, used: frame, coverage }
      variants.set(key, v)
    }
    v.previous.value = slots[1 - write].depthTexture!
    v.used = frame
    return v.pass.sync()
  }

  function render(view: T.Camera, scenes: readonly { scene: T.Scene; forceDepth?: boolean }[]) {
    const sameCamera = view === camera
    const stats = particles?.begin(view, scenes)
    renderer.setRenderTarget(slots[write])
    renderer.setClearColor(0, 0)
    renderer.autoClear = true
    let rigidDraws = 0,
      invalidDraws = 0,
      particleDraws = 0
    for (const { scene, forceDepth } of scenes) {
      const draw: Draw = (object, s, c, geometry, source, group, lights, clip, id) => {
        const history = particles?.draw(object)
        if (!forceDepth && !source.depthWrite && !history) return
        // The nearest contributing particle writes motion, irrespective of
        // its forward blending mode. Zero-alpha source-over fragments leave
        // the underlying motion intact. Additive emission can have zero alpha.
        const additive =
          (source.blending === T.AdditiveBlending && source.premultipliedAlpha) ||
          (source.blending === T.CustomBlending && source.blendSrc === T.OneFactor)
        const coverage =
          history && !forceDepth && !source.depthWrite ? (additive ? 'rgba' : 'alpha') : undefined
        const material = variant(source, history, coverage)
        if (history) {
          particleDraws++
          valid.value = sameCamera && history.ready ? 1 : 0
          renderer.renderObject(object, s, c, geometry, material, group, lights, clip, id)
          return
        }
        const position = geometry.getAttribute('position')
        const version =
          position instanceof T.InterleavedBufferAttribute ? position.data.version : position?.version
        const rigid =
          object instanceof T.Mesh &&
          !(object instanceof T.InstancedMesh) &&
          !(object instanceof T.SkinnedMesh) &&
          !(object instanceof T.BatchedMesh) &&
          !(geometry instanceof T.InstancedBufferGeometry) &&
          !geometry.morphAttributes.position &&
          !material.vertexNode &&
          !material.positionNode &&
          !material.depthNode &&
          !('displacementMap' in material && material.displacementMap)
        const last = poses.get(object)
        let pose = next.get(object)
        if (!pose) {
          pose = { clip: new T.Matrix4(), geometry, position, version, frame }
          next.set(object, pose)
        }
        pose.clip
          .multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse)
          .multiply(object.matrixWorld)
        pose.geometry = geometry
        pose.position = position
        pose.version = version
        pose.frame = rigid ? frame : -1
        if (
          rigid &&
          sameCamera &&
          last &&
          last.frame === frame - 1 &&
          last.geometry === geometry &&
          last.position === position &&
          last.version === version
        ) {
          matrix.value.copy(last.clip)
          valid.value = 1
          rigidDraws++
        } else {
          matrix.value.copy(pose.clip)
          valid.value = 0
          invalidDraws++
        }
        renderer.renderObject(object, s, c, geometry, material, group, lights, clip, id)
      }
      const { background, backgroundNode } = scene
      try {
        scene.background = scene.backgroundNode = null
        renderer.setRenderObjectFunction(draw)
        renderer.render(scene, view)
        renderer.autoClear = false
      } finally {
        scene.background = background
        scene.backgroundNode = backgroundNode
        renderer.setRenderObjectFunction(null)
      }
    }
    for (const [key, v] of variants)
      if (v.used !== frame) {
        variants.delete(key)
        v.pass.dispose()
      }
    const capture = particles?.capture(view)
    return {
      target: slots[write],
      historyValid: sameCamera,
      rigidDraws,
      invalidDraws,
      particleDraws,
      historyCaptures: capture?.historyCaptures ?? 0,
      historyUploadedBytes: capture?.historyUploadedBytes ?? 0,
      historyDispatches: capture?.historyDispatches ?? 0,
      particleIdentityTables: capture?.particleIdentityTables ?? 0,
      poolDraws: stats?.poolDraws ?? 0,
      particleHistoryBytes: stats?.particleHistoryBytes ?? 0,
    }
  }
  function reset() {
    camera = undefined
    poses = new WeakMap()
    next = new WeakMap()
    const retired: MaterialPass[] = []
    for (const [key, v] of variants)
      if (!(key instanceof T.Material)) {
        retired.push(v.pass)
        variants.delete(key)
      }
    releaseDrawResources([...retired, particles])
  }
  function commit(view: T.Camera) {
    camera = view
    write = 1 - write
    const tmp = poses
    poses = next
    next = tmp
    frame++
  }
  return {
    slots,
    render,
    reset,
    commit,
    dispose() {
      const views = [...variants.values()].map(v => v.pass)
      variants.clear()
      releaseDrawResources([...views, reset, ...slots])
    },
  }
}
