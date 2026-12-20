import type { Node } from 'three/webgpu'
import { cameraProjectionMatrix, mix, refract, screenUV, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { MaterialContext } from '../program-types.ts'
import { checkedSample, scalar, type SceneInputs, type SceneScalar } from './inputs.ts'

type UV = Node<'vec2'>
type Vector = Node<'vec3'>

function nonnegative(x: SceneScalar, name: string) {
  if (typeof x === 'number' && x < 0) throw new RangeError(name + ' must be nonnegative')
  return scalar(x, name).max(0)
}

/** Alpha multiplier from distances in metres. A positive bias adds a gap.
 * Width zero is a hard test. At equal depth the foreground wins. */
export function softParticleFade(
  sceneDepth: SceneScalar,
  particleDepth: SceneScalar,
  width: SceneScalar,
  bias: SceneScalar = 0,
): Node<'float'> {
  const gap = scalar(sceneDepth, 'sceneDepth')
    .sub(scalar(particleDepth, 'particleDepth'))
    .sub(scalar(bias, 'bias'))
  const fade = nonnegative(width, 'width')
  return fade.greaterThan(0).select(smoothstep(0, fade.max(1e-8), gap), gap.greaterThan(0).toFloat())
}

/** Full displaced position in the input coordinate system. A zero normal leaves the vertex fixed. */
export function displaceVertex(position: Vector, normal: Vector, distance: SceneScalar): Vector {
  const delta = scalar(distance, 'distance').div(normal.length().max(1e-8))
  return position.add(normal.mul(delta))
}

export interface RefractionOptions {
  /** Index of refraction of a medium entered from air. At least one. */
  readonly ior?: SceneScalar
  /** Travel distance along the refracted ray in metres. */
  readonly thickness?: SceneScalar
  readonly orthographic?: boolean
  readonly projectionMatrix?: Node<'mat4'>
}

/** Single-interface Snell approximation. Both inputs are in view space.
 * Project a short segment of the transmitted ray into top-left screen UV space. */
export function refractionOffset(position: Vector, normal: Vector, options: RefractionOptions = {}): UV {
  const { ior = 1.33, thickness = 0.05, projectionMatrix = cameraProjectionMatrix } = options
  if (typeof ior === 'number' && ior < 1) throw new RangeError('ior must be at least one')
  const incident = options.orthographic ? vec3(0, 0, -1) : position.div(position.length().max(1e-8))
  const n = normal.div(normal.length().max(1e-8))
  const face = n.dot(incident).greaterThan(0).select(n.negate(), n)
  const ray = refract(incident, face, scalar(ior, 'ior').max(1).reciprocal())
  const end = position.add(ray.mul(nonnegative(thickness, 'thickness')))
  const a = projectionMatrix.mul(vec4(position, 1)),
    b = projectionMatrix.mul(vec4(end, 1))
  const delta = b.xy
    .div(b.w.max(1e-6))
    .sub(a.xy.div(a.w.max(1e-6)))
    .mul(vec2(0.5, -0.5))
  return a.w.min(b.w).greaterThan(1e-6).select(delta, vec2(0))
}

/** Displacement and edge fade are in normalized screen UV units. Outside the frame
 * return the undistorted coordinate so large offsets cannot smear the border. */
export function distortSceneUV(uv: UV, offset: UV, edgeFade: SceneScalar = 0.015): UV {
  const center = uv.saturate()
  const target = center.add(offset)
  const margin = target.min(target.oneMinus())
  const distance = margin.x.min(margin.y)
  const width = nonnegative(edgeFade, 'edgeFade')
  const weight = width
    .greaterThan(0)
    .select(smoothstep(0, width.max(1e-8), distance), distance.greaterThanEqual(0).toFloat())
  return mix(center, target, weight).saturate()
}

export interface SceneRefractionOptions {
  readonly edgeFade?: SceneScalar
  /** Fade back to the original color within this many metres of an occluder. */
  readonly depthFade?: SceneScalar
  /** Disable the destination depth read when no edge guard is required. */
  readonly guardDepth?: boolean
}

/** Use a host-provided linear color copy. With destination depth, reject foreground
 * leaks by mixing two sampled colors instead of interpolating through an occluder. */
export function refractScene(
  scene: SceneInputs & Pick<MaterialContext, 'depth'>,
  offset: UV,
  options: SceneRefractionOptions = {},
): Node<'vec4'> {
  if (!scene.sceneColor) throw new TypeError('refractScene requires a sceneColor sampler')
  const center = scene.screenUV ?? screenUV
  const at = distortSceneUV(center, offset, options.edgeFade)
  const sample = checkedSample(scene.sceneColor(at), 'vec4')
  if (options.guardDepth === false || !scene.sampleSceneDepth) return sample
  const depth = checkedSample(scene.sampleSceneDepth(at), 'float')
  const visible = softParticleFade(depth, scene.depth, options.depthFade ?? 0.025)
  return mix(checkedSample(scene.sceneColor(center.saturate()), 'vec4'), sample, visible)
}
