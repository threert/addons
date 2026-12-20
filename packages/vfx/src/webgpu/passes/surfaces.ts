import * as T from 'three/webgpu'
import { cameraProjectionMatrixInverse, screenUV, texture, vec4 } from 'three/tsl'
import { check } from '../../error.ts'
import type { MaterialContext } from '../program.ts'

type UV = T.Node<'vec2'>

/** TSL operator nodes can defer their type until Three builds the shader. */
export function checkNode(value: T.Node | undefined, type: string, path: string): asserts value is T.Node {
  check(value?.isNode, path, 'expected a TSL node')
  const known =
    value.nodeType ??
    ('isInputNode' in value && 'value' in value ? T.NodeUtils.getValueType(value.value) : null)
  check(
    !known || known === type || (type === 'vec3' && known === 'color'),
    path,
    'expected a ' + type + ' node',
  )
}

export function passTarget(name: string) {
  const depthTexture = new T.DepthTexture(1, 1, T.FloatType)
  depthTexture.name = 'VFX ' + name + ' depth'
  const target = new T.RenderTarget(1, 1, {
    type: T.HalfFloatType,
    depthTexture,
    colorSpace: T.LinearSRGBColorSpace,
    generateMipmaps: false,
    samples: 0,
  })
  target.texture.name = 'VFX ' + name
  return target
}

/** Reconstruct from WebGPU device depth. No assumption of a symmetric frustum. */
export function eyePosition(q: UV, raw: T.Node<'float'>) {
  const p = cameraProjectionMatrixInverse.mul(vec4(q.x.mul(2).sub(1), q.y.mul(-2).add(1), raw, 1))
  return p.xyz.div(p.w)
}

export function passInputs(source: T.RenderTarget) {
  const sceneColor = (q: UV) => texture(source.texture, q)
  const sampleSceneDepth = (q: UV) => eyePosition(q, texture(source.depthTexture!, q).r).z.negate()
  return Object.freeze({ sceneColor, sampleSceneDepth })
}

/** Read only the immutable backdrop. Offset is in top-left UV units.
 * Reject off-screen taps and foreground leaks on either side of a silhouette. */
export function distortScene(
  context: Pick<MaterialContext, 'screenUV' | 'sceneColor' | 'sampleSceneDepth' | 'depth'>,
  offset: UV,
): T.Node<'vec4'> {
  const { screenUV: q, sceneColor, sampleSceneDepth, depth } = context
  const path = '/distortion'
  checkNode(q, 'vec2', path + '/screenUV')
  check(typeof sceneColor === 'function', path + '/sceneColor', 'declare sceneColor')
  check(typeof sampleSceneDepth === 'function', path + '/sampleSceneDepth', 'declare sceneDepth')
  checkNode(depth, 'float', path + '/depth')
  checkNode(offset, 'vec2', path + '/offset')
  const tap = q.add(offset)
  const inside = tap.x
    .greaterThanEqual(0)
    .and(tap.x.lessThan(1))
    .and(tap.y.greaterThanEqual(0))
    .and(tap.y.lessThan(1))
  const visible = sampleSceneDepth(q)
    .greaterThanEqual(depth)
    .and(sampleSceneDepth(tap).greaterThanEqual(depth))
  return sceneColor(inside.and(visible).select(tap, q))
}

/** Native Three fullscreen triangle. The depth write seeds the next scene's
 * depth test without binding its sampled input as a writable attachment. */
export function copySurface(source: T.RenderTarget) {
  const mat = new T.NodeMaterial()
  mat.name = 'VFX copy ' + source.texture.name
  mat.fragmentNode = texture(source.texture, screenUV)
  mat.depthNode = texture(source.depthTexture!, screenUV).r
  mat.depthTest = mat.depthWrite = true
  mat.depthFunc = T.AlwaysDepth
  mat.blending = T.NoBlending
  mat.fog = false
  const quad = new T.QuadMesh(mat)
  return {
    render(renderer: T.WebGPURenderer) {
      quad.render(renderer)
    },
    dispose() {
      mat.dispose()
    },
  }
}
