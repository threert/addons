import * as T from 'three/webgpu'
import {
  cameraWorldMatrix,
  float,
  instanceIndex,
  storage,
  uint,
  vec2,
  vec3,
  vec4,
  vertexIndex,
  wgslFn,
} from 'three/tsl'
import type { EmitterProfile, Output } from '../../model.ts'
import { trailFrame, trailHeader, trailPoint, trailPoints, trailStride } from '../../execution/trails.ts'
import type { DrawNodes } from '../pool/output.ts'
import type { drawAppearance } from '../lifecycle/sprite.ts'
import { curveBody } from '../lifecycle/pose.ts'
import { viewOf } from '../material-view.ts'
import { releaseDrawResources } from '../release.ts'
import { createTrailOrder } from './device.ts'

export { sampleTrails, resetTrails } from './device.ts'

export function trailGeometry() {
  const geometry = new T.BufferGeometry()
  try {
    const indices = new Uint32Array(6 * (trailPoints - 1))
    for (let i = 0; i < trailPoints - 1; i++) {
      const j = 2 * i
      indices.set([j, j + 1, j + 3, j, j + 3, j + 2], 6 * i)
    }
    geometry.setIndex(new T.BufferAttribute(indices, 1))
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(6 * trailPoints), 3))
    return geometry
  } catch (error) {
    return releaseDrawResources([geometry], error)
  }
}

const asUint = wgslFn<T.Node[]>('fn trailKey(bits:f32)->u32{return bitcast<u32>(bits);}')
const edge = wgslFn<T.Node[]>(`
fn trailEdge(center:vec3f,delta:vec3f,view:vec3f,halfWidth:f32)->vec3f {
  let tangent=delta*inverseSqrt(max(dot(delta,delta),1e-20));
  var side=cross(tangent,view);
  if(dot(side,side)<1e-10){
    side=cross(tangent,select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(tangent.y)>.95));
  }
  return center+side*(halfWidth*inverseSqrt(max(1e-16,dot(side,side))));
}`)

/** Reconstruct the two camera-facing edges from the saved centerline for each
 * camera independently. Only vertex fetches are needed to render a new view. */
export function createPoolTrail(
  renderer: T.WebGPURenderer,
  profile: EmitterProfile,
  output: Output,
  capacity: number,
  maxTrails: number,
  visual = false,
) {
  const { shape } = output
  if (shape.kind !== 'trail') throw TypeError('Expected trail geometry')
  const { history, indices, trails, order } = createTrailOrder(
    renderer,
    profile,
    output,
    capacity,
    maxTrails,
    visual,
  )
  try {
    const widthCurve = wgslFn<T.Node[]>(`fn trailWidth(t:f32)->f32 {${curveBody(shape.width)}}`)
    const rows = storage(history, 'vec4', history.count).toReadOnly()
    const slot = storage(indices, 'uint', trails).toReadOnly().element(instanceIndex).toVar()
    const base = slot.mul(uint(trailStride)).add(uint(trailFrame)).toVar()
    const keys = rows.element(base)
    const meta = rows.element(base.add(uint(1))).toVar()
    const last = meta.x.max(float(1)).sub(1)
    const point = uint(float(vertexIndex.div(uint(2))).min(last)).toVar()
    const side = float(vertexIndex.mod(uint(2)))
    const address = (i: T.Node<'uint'>) => base.add(uint(trailHeader)).add(i.mul(uint(trailPoint)))
    const at = address(point)
    const center = rows.element(at)
    const previous = rows.element(address(uint(float(point).sub(1).max(0))))
    const next = rows.element(address(uint(float(point).add(1).min(last))))
    const tint = rows.element(at.add(uint(1)))
    const data = rows.element(at.add(uint(2))).toVar()
    const anchor = rows.element(base.add(uint(2))).toVar()
    const axis = (i: number) => rows.element(base.add(uint(i))).xyz
    const world = (v: T.Node<'vec3'>) => axis(3).mul(v.x).add(axis(4).mul(v.y)).add(axis(5).mul(v.z))
    const p = anchor.xyz.add(world(center.xyz)).toVar()
    const tangent = world(next.xyz.sub(previous.xyz))
    const width = (widthCurve(data.z) as T.Node<'float'>).max(0).mul(data.x).mul(anchor.w)
    const position = edge(p, tangent, viewOf(p), width.mul(side.sub(0.5))) as T.Node<'vec3'>
    const normal = cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize()
    const color = vec4(tint.xyz, tint.w.mul(meta.y))
    const appearance: ReturnType<typeof drawAppearance> = {
      position,
      normal,
      color,
      localUV: vec2(data.z, side),
      dispose() {},
    }
    const nodes: DrawNodes = {
      position: p,
      velocity: vec3(0),
      normal,
      age: data.y,
      lifetime: float(1),
      time: rows.element(uint(0)).x,
      size: width,
      tint: tint.xyz,
      gain: float(1),
      batch: asUint(keys.x) as T.Node<'uint'>,
      index: asUint(keys.y) as T.Node<'uint'>,
      attributes: {},
      inputs: {},
    }
    const index = slot.mul(uint(trailPoints)).add(point)
    const trail = { history, capacity: trails * trailPoints }
    return { nodes, appearance, order, index, trail }
  } catch (error) {
    return releaseDrawResources([order], error)
  }
}
