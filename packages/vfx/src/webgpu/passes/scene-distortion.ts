import * as T from 'three/webgpu'
import { float, positionGeometry, screenSize, screenUV, vec2, vec4 } from 'three/tsl'
import { check } from '../../error.ts'
import { record } from '../../source.ts'
import { releaseDrawResources } from '../release.ts'
import { receiver } from './receiver.ts'
import { checkNode, type passInputs } from './surfaces.ts'

type Surface = ReturnType<typeof passInputs>
export interface SceneDistortionContext extends Surface {
  readonly screenUV: T.Node<'vec2'>
  readonly sceneDepth: T.Node<'float'>
  readonly position: T.Node<'vec3'>
  readonly normal: T.Node<'vec3'>
  readonly view: T.Node<'vec3'>
}
export interface SceneDistortionSample {
  /** Nearest affected plane in positive camera-axis metres. */
  readonly depth: T.Node<'float'>
  /** Offset in normalized UV units, right and down are positive. */
  readonly offset: T.Node<'vec2'>
  readonly opacity?: T.Node<'float'>
}
export interface SceneDistortionOptions {
  readonly order?: number
}
export interface SceneDistortion {
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly disposed: boolean
  dispose(): void
}

function lensFragment(
  target: T.RenderTarget,
  inputs: Surface,
  lens: (ctx: SceneDistortionContext) => SceneDistortionSample,
) {
  const { position, normal, view, eye } = receiver(target)
  const sceneDepth = eye.z.negate()
  const value = lens({ ...inputs, position, normal, view, screenUV, sceneDepth })
  record(value as unknown, '/distortion/sample', ['depth', 'offset', 'opacity'])
  const { depth, offset, opacity = float(1) } = value
  checkNode(depth, 'float', '/distortion/depth')
  checkNode(offset, 'vec2', '/distortion/offset')
  checkNode(opacity, 'float', '/distortion/opacity')
  const tap = screenUV.add(offset)
  const inside = tap.x
    .greaterThanEqual(0)
    .and(tap.x.lessThan(1))
    .and(tap.y.greaterThanEqual(0))
    .and(tap.y.lessThan(1))
  // Color filtering covers up to four texels. Testing just one depth can
  // pull a bright foreground silhouette into the adjacent background.
  const pixel = tap.mul(screenSize).sub(0.5)
  const corner = pixel.floor().add(0.5),
    fraction = pixel.fract()
  function clear(x: number, y: number) {
    const uv = corner.add(vec2(x, y)).div(screenSize)
    const wx = x ? fraction.x : fraction.x.oneMinus()
    const wy = y ? fraction.y : fraction.y.oneMinus()
    return wx.mul(wy).lessThan(1e-6).or(inputs.sampleSceneDepth(uv).greaterThanEqual(depth))
  }
  const active = sceneDepth
    .greaterThanEqual(depth)
    .and(depth.greaterThan(0))
    .and(inside)
    .and(offset.dot(offset).greaterThan(1e-18))
    .and(clear(0, 0))
    .and(clear(0, 1))
    .and(clear(1, 0))
    .and(clear(1, 1))
  // An inactive lens must preserve earlier decals and distortions.
  return vec4(inputs.sceneColor(active.select(tap, screenUV)).rgb, active.select(opacity.saturate(), 0))
}

export function createLens(
  target: T.RenderTarget,
  inputs: Surface,
  scene: T.Scene,
  lens: (ctx: SceneDistortionContext) => SceneDistortionSample,
  options: SceneDistortionOptions,
  idle: () => void,
  retire: (item: SceneDistortion) => void,
): SceneDistortion {
  record(options as unknown, '/distortion', ['order'])
  check(typeof lens === 'function', '/distortion/lens', 'expected a TSL lens function')
  const { order = 3000 } = options
  check(Number.isFinite(order), '/distortion/order', 'expected a finite draw order')
  const fragment = lensFragment(target, inputs, lens)
  idle()
  const mat = new T.NodeMaterial()
  const geo = new T.BufferGeometry()
  const mesh = new T.Mesh(geo, mat)
  let disposed = false
  const handle = {
    mesh,
    get disposed() {
      return disposed
    },
    dispose() {
      if (disposed) return
      idle()
      releaseDrawResources([detach, mat])
    },
  }
  function detach() {
    if (disposed) return
    disposed = true
    mat.removeEventListener('dispose', detach)
    retire(handle)
    releaseDrawResources([() => mesh.removeFromParent(), geo])
  }
  try {
    geo.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    mat.vertexNode = vec4(positionGeometry.xy, 0, 1)
    mat.fragmentNode = fragment
    mat.transparent = true
    mat.depthWrite = mat.depthTest = mat.fog = mat.toneMapped = false
    mat.addEventListener('dispose', detach)
    mesh.name = 'Scene refraction'
    mesh.frustumCulled = false
    mesh.renderOrder = order
    scene.add(mesh)
    return handle
  } catch (error) {
    return releaseDrawResources([detach, mat], error)
  }
}
