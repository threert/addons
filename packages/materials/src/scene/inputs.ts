import { LinearSRGBColorSpace, NoColorSpace, type Node, type Texture } from 'three/webgpu'
import { float, ivec2, screenUV, texture, textureSize, vec2 } from 'three/tsl'
import { MaterialError } from '../parameters.ts'
import { declaredType } from '../program-inputs.ts'
import type { MaterialContext } from '../program-types.ts'

export type SceneScalar = number | Node<'float'>
type UV = Node<'vec2'>

/** Raw depth uses the [0,1] hardware depth range. Linear textures already store -viewZ in metres. */
export type SceneProjection =
  | { readonly projection: 'linear' }
  | {
      readonly projection: 'orthographic' | 'perspective'
      readonly near: SceneScalar
      readonly far: SceneScalar
      readonly reversed?: boolean
    }
export type SceneDepthTexture = SceneProjection & { readonly texture: Texture }
export interface SceneInputOptions {
  /** A resolved, linear-sRGB scene copy from a previous pass. */
  readonly color?: Texture
  /** The matching depth buffer or a scalar texture with depth in its red channel. */
  readonly depth?: SceneDepthTexture
  /** Normalized coordinates within both scene copies, origin at the top left. */
  readonly screenUV?: UV
}
export type SceneInputs = Pick<MaterialContext, 'screenUV' | 'sceneColor' | 'sceneDepth' | 'sampleSceneDepth'>

// Only the frozen result of sceneInputs can own a lazy depth accessor in
// otherwise data-only mesh settings. Arbitrary host getters stay unevaluated.
const sceneBindings = new WeakSet<object>()
export function isSceneBinding(value: object) {
  return sceneBindings.has(value)
}

/** Validate a requested read without issuing a second probe to the host. */
export function checkedSample<T extends 'float' | 'vec4'>(value: Node<T>, expected: T): Node<T> {
  const type = declaredType(value)
  if (!value?.isNode || (type && type !== expected)) {
    const key = expected === 'float' ? 'sampleSceneDepth' : 'sceneColor'
    throw new MaterialError(
      'INVALID_SAMPLER',
      '/context/' + key,
      type ?? typeof value,
      expected,
      'The scene sampler must return a TSL node of the declared type.',
    )
  }
  return value
}

export function scalar(x: SceneScalar, name: string): Node<'float'> {
  if (typeof x === 'number') {
    if (!Number.isFinite(Math.fround(x))) throw new RangeError(name + ' must be a finite float')
    return float(x)
  }
  if (!x?.isNode || (x.nodeType && x.nodeType !== 'float'))
    throw new TypeError(name + ' expects a scalar TSL node')
  return x
}

function checkProjection(camera: SceneProjection) {
  if (camera?.projection === 'linear') return
  if (camera?.projection !== 'orthographic' && camera?.projection !== 'perspective') {
    throw new TypeError('Expected perspective, orthographic or linear scene depth')
  }
  const { near, far, reversed } = camera
  if (reversed !== undefined && typeof reversed !== 'boolean')
    throw new TypeError('reversed must be a boolean')
  scalar(near, 'near')
  scalar(far, 'far')
  if (
    typeof near === 'number' &&
    (near < 0 || (camera.projection === 'perspective' && Math.fround(near) === 0))
  ) {
    throw new RangeError('Perspective near must be positive. Orthographic near may be zero.')
  }
  if (typeof far === 'number' && Math.fround(far) <= (typeof near === 'number' ? Math.fround(near) : 0)) {
    throw new RangeError('far must be greater than near')
  }
}

/** Positive axial distance in metres. Finite camera planes may also be live TSL uniforms.
 * The two depth weights stay separate to retain near-zero precision with reversed depth. */
export function linearSceneDepth(raw: SceneScalar, camera: SceneProjection): Node<'float'> {
  checkProjection(camera)
  const z = scalar(raw, 'depth')
  if (camera.projection === 'linear') return z.max(0)
  const d = z.saturate()
  const near = scalar(camera.near, 'near'),
    far = scalar(camera.far, 'far')
  const wNear = camera.reversed ? d : d.oneMinus()
  const wFar = camera.reversed ? d.oneMinus() : d
  if (camera.projection === 'orthographic') return near.mul(wNear).add(far.mul(wFar))
  return near.div(wNear.add(wFar.mul(near.div(far))))
}

function checkTexture(map: Texture, depth: boolean) {
  if (
    !map?.isTexture ||
    'isCubeTexture' in map ||
    map.isArrayTexture ||
    'isDataArrayTexture' in map ||
    'isCompressedArrayTexture' in map ||
    'isData3DTexture' in map
  ) {
    throw new TypeError('Expected a resolved 2D scene texture')
  }
  if ('isDepthTexture' in map && (!depth || ('compareFunction' in map && map.compareFunction != null))) {
    throw new TypeError('Depth textures require ordinary depth reads without comparison')
  }
  if (map.colorSpace !== NoColorSpace && (depth || map.colorSpace !== LinearSRGBColorSpace)) {
    throw new TypeError(
      depth ? 'Scene depth must use NoColorSpace' : 'Scene color must contain linear-sRGB values',
    )
  }
}

function checkUV(at: UV) {
  if (!at?.isNode || (at.nodeType && at.nodeType !== 'vec2'))
    throw new TypeError('screenUV expects a TSL vec2')
}

// Three r187 returns uvec2 here. Its declaration only exposes the base Node class.
function dimensions(map: Texture) {
  return vec2(textureSize(texture(map)) as unknown as Node<'uvec2'>)
}

/** Linear RGBA, LOD 0. Clamp to texel centers even if the host texture uses RepeatWrapping. */
export function sampleSceneColor(map: Texture, at: UV = screenUV): Node<'vec4'> {
  checkTexture(map, false)
  checkUV(at)
  const half = vec2(0.5).div(dimensions(map))
  return texture(map, at.clamp(half, half.oneMinus()), 0)
}

/** Nearest texel at LOD 0. An explicit load avoids interpolation across a depth silhouette. */
export function sampleSceneDepth(source: SceneDepthTexture, at: UV = screenUV): Node<'float'> {
  const map = source?.texture
  checkTexture(map, true)
  checkUV(at)
  const size = dimensions(map)
  const pixel = ivec2(at.saturate().mul(size).floor().min(size.sub(1)))
  // A native depth texture returns f32, while ordinary R/RGBA textures return a vector.
  const raw = 'isDepthTexture' in map ? texture<'float'>(map).load(pixel) : texture(map).load(pixel).r
  return linearSceneDepth(raw, source)
}

/** Create just the optional scene portion of MaterialContext. The host owns both textures.
 * No render passes, captures or global state. Sampling callbacks only construct requested reads. */
export function sceneInputs(options: SceneInputOptions = {}): SceneInputs {
  const { color, depth, screenUV: at = screenUV } = options
  checkUV(at)
  if (color !== undefined) checkTexture(color, false)
  if (depth !== undefined) {
    checkTexture(depth?.texture, true)
    checkProjection(depth)
  }
  const image = depth && { ...depth }
  const sample = image && ((uv: UV) => sampleSceneDepth(image, uv))
  let center: Node<'float'> | undefined
  const result: SceneInputs = {
    screenUV: at,
    ...(color && { sceneColor: (uv: UV) => sampleSceneColor(color, uv) }),
    ...(sample && { sampleSceneDepth: sample }),
  }
  if (sample)
    Object.defineProperty(result, 'sceneDepth', { enumerable: true, get: () => (center ??= sample(at)) })
  sceneBindings.add(result)
  return Object.freeze(result)
}
