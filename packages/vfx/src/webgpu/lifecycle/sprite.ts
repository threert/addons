import type * as T from 'three/webgpu'
import {
  cameraProjectionMatrix,
  cameraWorldMatrix,
  float,
  normalLocal,
  positionGeometry,
  uint,
  vec2,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl'
import type { EmitterProfile, Output } from '../../model.ts'
import type { MaterialContext } from '../program.ts'
import { curveTable } from '../curves.ts'
import { matrixTag } from '../multi/affine.ts'
import { meshNormal, streak, streakFrame, tileUV } from '../output.ts'
import type { DrawNodes } from '../pool/output.ts'
import { authored } from './launch.ts'
import { drawTransform, localGravity, orientation } from './pose.ts'

const rotate = wgslFn<T.Node[]>(`
fn spriteCorner(corner:vec2f,extent:vec2f,angle:f32)->vec2f {
  let q=corner*extent;
  return q*cos(angle)+vec2f(-q.y,q.x)*sin(angle);
}`)

const randomFrame = wgslFn<T.Node[]>(`
fn drawTile(bits:vec2f,count:u32)->f32 {
  let low=(u32(bits.x)*count)>>16u;
  return f32((u32(bits.y)*count+low)>>16u);
}`)
const column = wgslFn<T.Node[]>('fn drawColumn(m:mat4x4f,i:u32)->vec4f{return m[i];}')

// Preserve world-space forces outside the surviving span of a flattened
// socket. The largest independent pair is the same one used by inverseBasis.
export const projection = `
fn drawProjection(b:mat3x3f,v:vec3f)->vec3f {
  let a=cross(b[1],b[2]); let c=cross(b[2],b[0]); let d=cross(b[0],b[1]);
  let det=dot(b[0],a);
  let lengths=vec3f(dot(b[0],b[0]),dot(b[1],b[1]),dot(b[2],b[2]));
  let largest=max(lengths.x,max(lengths.y,lengths.z));
  if(largest<=0.){return vec3f(0.);}
  if(abs(det)>1.e-6*largest*sqrt(largest)){
    return vec3f(dot(v,a),dot(v,c),dot(v,d))/det;
  }
  let areas=vec3f(dot(d,d),dot(a,a),dot(c,c));
  let best=max(areas.x,max(areas.y,areas.z));
  var result=vec3f(0.);
  if(best>1.e-12*largest*largest){
    let i=select(select(2u,1u,areas.y==best),0u,areas.x==best);
    let j=(i+1u)%3u;
    let dual=cross(b[i],b[j])/best;
    result[i]=dot(cross(b[j],dual),v);
    result[j]=dot(cross(dual,b[i]),v);
  }else{
    let i=select(select(2u,1u,lengths.y==largest),0u,lengths.x==largest);
    result[i]=dot(b[i],v)/largest;
  }
  return result;
}`

/** Columns 0..2 contain the fully composed world axes and streak velocity.
 * The fourth is the displaced center and the camera-facing twist. */
function drawFrame(profile: EmitterProfile, o: Output, nodes: DrawNodes, phase: T.Node<'float'>) {
  const [x, y, z, keys] = nodes.axes!
  const { style, launch } = nodes[authored]!
  const turn = o.shape.kind === 'stretched' && (o.rotation || o.hinge)
  const code = wgsl(orientation(profile) + drawTransform(o) + (turn ? projection : ''))
  const frame = wgslFn<T.Node[]>(
    `
fn drawFrame(a:vec4f,b:vec4f,c:vec4f,keys:vec4f,style:vec4f,launchZ:f32,age:f32,phase:f32,
             pos:vec3f,v:vec3f,multiplier:f32,scale:vec3f)->mat4x4f {
  let spin=drawSpin(keys,style,age);
  let basis=mat3x3f(a.xyz,b.xyz,c.xyz)*spin;
  let part=drawLocal(phase);
  let rotation=mat3x3f(part[0].xyz,part[1].xyz,part[2].xyz);
  let axes=basis*rotation;
  let size=scale*vec3f(a.w,b.w,c.w)*multiplier;
  ${
    turn
      ? `let source=transpose(spin)*(vec3f(style.xy,launchZ)+age*${localGravity(profile)});
  let local=source+drawProjection(basis,v-basis*source);
  let velocity=v+basis*(rotation*local-local);`
      : 'let velocity=v;'
  }
  return mat4x4f(vec4f(axes[0]*size.x,velocity.x),vec4f(axes[1]*size.y,velocity.y),
                 vec4f(axes[2]*size.z,velocity.z),vec4f(pos+basis*(part[3].xyz*multiplier),part[3].w));
}`,
    [code],
  )
  const scale = Array.isArray(o.scale) ? vec3(...o.scale) : vec3(o.scale ?? 1)
  const result = (
    frame(
      x,
      y,
      z,
      keys,
      style,
      turn ? launch.w : float(0),
      nodes.age,
      phase,
      nodes.position,
      nodes.velocity,
      nodes.size,
      scale,
    ) as T.Node<'mat4'>
  ).toVar()
  const read = (i: number) => (column(result, uint(i)) as T.Node<'vec4'>).toVar()
  return { x: read(0), y: read(1), z: read(2), center: read(3) }
}

type Vector = T.Node<'vec3'>
type Transform = Pick<MaterialContext, 'meshPoint' | 'meshDirection'>
interface Shape {
  position: Vector
  normal: Vector
  transform?: Transform
}

function shape(
  profile: EmitterProfile,
  o: Output,
  nodes: DrawNodes,
  phase: T.Node<'float'>,
  growth: Vector,
): Shape {
  const { style } = nodes[authored]!
  const { kind } = o.shape
  const pose = nodes.axes ? drawFrame(profile, o, nodes, phase) : undefined
  const center = pose?.center.xyz ?? nodes.position
  if (kind === 'mesh') {
    const { x, y, z } = pose!
    const direction = (v: Vector) =>
      x.xyz
        .mul(v.x.mul(growth.x))
        .add(y.xyz.mul(v.y.mul(growth.y)))
        .add(z.xyz.mul(v.z.mul(growth.z)))
    const point = (v: Vector) => center.add(direction(v))
    const normal = (
      meshNormal(normalLocal, x.xyz, vec4(y.xyz, matrixTag), z.xyz, growth) as Vector
    ).normalize()
    return {
      position: point(positionGeometry),
      normal,
      transform: { meshPoint: point, meshDirection: direction },
    }
  }
  if (o.shape.kind === 'stretched') {
    const { x, y, z } = pose!
    const velocity = vec3(x.w, y.w, z.w)
    const basis = (
      streakFrame(velocity, center, cameraWorldMatrix, cameraProjectionMatrix) as T.Node<'mat3'>
    ).toVar()
    const extent = vec3(x.xyz.length().mul(growth.x), 0, 0)
    const offset = streak(
      positionGeometry,
      extent,
      velocity,
      basis,
      vec2(o.shape.length, o.shape.speed),
    ) as Vector
    return { position: center.add(offset), normal: basis.mul(vec3(0, 0, 1)) }
  }
  const scale = Array.isArray(o.scale) ? vec2(o.scale[0], o.scale[1]) : vec2(o.scale ?? 1)
  const size = pose ? vec2(pose.x.xyz.length(), pose.y.xyz.length()) : style.xy.mul(nodes.size).mul(scale)
  const roll = (pose?.center.w ?? float(0)).sub(style.z.add(style.w.mul(nodes.age)))
  const corner = rotate(positionGeometry.xy, growth.xy.mul(size), roll) as T.Node<'vec2'>
  return {
    position: center.add(cameraWorldMatrix.mul(vec4(corner, 0, 0)).xyz),
    normal: cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize(),
  }
}

/** All outputs gather a common particle and evaluate only their own appearance.
 * Curves retain the same Hermite keys as the ordinary renderer. */
export function drawAppearance(
  profile: EmitterProfile,
  o: Output,
  nodes: DrawNodes,
  phase: T.Node<'float'>,
  uv: T.Node<'vec2'>,
) {
  const { sprite, launch } = nodes[authored]!
  const curves = curveTable([o, ...(Array.isArray(o.gain) ? [{ ...o, opacity: o.gain }] : [])])
  try {
    const lifetime = curves.read(float(0), phase).toVar()
    const rendered = shape(profile, o, nodes, phase, lifetime.yzw.max(0))
    let localUV = uv
    if (o.atlas) {
      const { columns, rows, frame } = o.atlas
      const index =
        frame !== 'random'
          ? float(frame)
          : nodes.axes
            ? (randomFrame(nodes.axes[3].zw, uint(columns * rows)) as T.Node<'float'>)
            : launch.w
      localUV = tileUV(uv, index, vec2(columns, rows)) as T.Node<'vec2'>
    }
    const g = o.gain
    const gain = Array.isArray(g)
      ? curves.read(float(4), phase).x.max(0)
      : typeof g === 'object'
        ? (nodes.attributes[g.attribute] as T.Node<'float'>).mul(g.scale).add(g.base).max(0)
        : float(g ?? 1)
    const tint = o.tint ? vec3(...o.tint) : vec3(1)
    const color = vec4(
      sprite.xyz.mul(nodes.tint).mul(nodes.gain).mul(tint).mul(gain),
      sprite.w.mul(lifetime.x.saturate()),
    )
    return { ...rendered, localUV, color, dispose: curves.dispose }
  } catch (error) {
    curves.dispose()
    throw error
  }
}
