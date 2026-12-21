import * as T from 'three/webgpu'
import type { EffectContext, EffectLayer, NativeComponent } from './definition.ts'
import type { GeometryCache } from '../geometry/index.ts'
import { check } from '../../error.ts'
import { createAnchorRibbon } from '../links/index.ts'
import { releaseDrawResources } from '../release.ts'

export function createComponent(
  layer: EffectLayer,
  cache: GeometryCache,
  context: EffectContext,
): NativeComponent {
  const { seed, params, pipeline } = context
  check(!pipeline?.disposed, '/pipeline', 'pipeline disposed')
  if (layer.kind === 'native') return layer.create(context)
  if (layer.kind === 'ribbon') {
    const { source, kind: _, ...options } = layer
    const trail = createAnchorRibbon(source, options)
    return {
      object: trail.mesh,
      update(frame) {
        trail.update(frame.sample(source))
      },
      dispose() {
        trail.dispose()
      },
    }
  }
  const owned: ({ dispose(): void } | (() => void))[] = []
  try {
    const geometry = cache.resolve(layer.geometry, { time: 0, delta: 0, seed })
    owned.push(geometry)
    const factory = 'createMeshMaterial' in layer.material ? layer.material : undefined
    const needs = factory?.spec?.requirements
    const readsScene = needs?.sceneColor || needs?.sceneDepth
    check(!readsScene || pipeline, '/pipeline', 'provide a scene pipeline for a scene-reading material')
    const source = readsScene ? pipeline : undefined
    const program = factory?.createMeshMaterial(source?.inputs)
    if (program) owned.push(program)
    const material = program?.material ?? (layer.material as T.Material)
    const object =
      layer.kind === 'instances'
        ? new T.InstancedMesh(geometry.geometry, material, layer.count)
        : new T.Mesh(geometry.geometry, material)
    if (object instanceof T.InstancedMesh) owned.push(object)
    if (layer.renderOrder !== undefined) object.renderOrder = layer.renderOrder
    object.frustumCulled = layer.frustumCulled ?? !(program || layer.motion || geometry.dynamic)
    const motion = layer.motion?.bind(object, { seed, params })
    if (motion) owned.push(motion)
    // A deferred shader may keep the sampler hidden until node compilation.
    if (source) owned.push(source.route(object, 'effects'))
    return {
      object,
      update(frame) {
        const { time, dt } = frame
        if (geometry.dynamic) object.geometry = geometry.update({ time, delta: dt, seed })
        program?.update(time, layer.inputs?.(frame))
        motion?.seek(time)
        if (object.frustumCulled && object instanceof T.InstancedMesh && (motion || geometry.dynamic))
          object.computeBoundingSphere()
      },
      dispose() {
        releaseDrawResources(owned.reverse())
      },
    }
  } catch (error) {
    releaseDrawResources(owned.reverse(), error)
  }
}
