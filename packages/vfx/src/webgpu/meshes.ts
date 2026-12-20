import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  normalWorld,
  positionGeometry,
  positionWorld,
  uv,
  wgslFn,
} from 'three/tsl'
import type { Vec3 } from '../types.ts'

export type Shape = 'reticle' | 'ring' | 'orb'

/** Own one primitive and one bounded instance stream. Never recycle attributes
 * between independent draw calls. WebGPU can retain them until submission. */
export function geometryBatch(
  parent: T.Group,
  source: T.BufferGeometry,
  material: T.MeshBasicNodeMaterial,
  names: readonly string[],
  capacity: number,
  order: number,
) {
  const stride = names.length * 4
  const data = new Float32Array(capacity * stride)
  const stream = new T.InstancedInterleavedBuffer(data, stride).setUsage(T.DynamicDrawUsage)
  const geometry = new T.InstancedBufferGeometry()
  geometry.setIndex(source.index)
  let staticBytes = source.index?.array.byteLength ?? 0
  for (const [name, a] of Object.entries(source.attributes)) {
    geometry.setAttribute(name, a)
    staticBytes += a.array.byteLength
  }
  for (let i = 0; i < names.length; i++)
    geometry.setAttribute(names[i], new T.InterleavedBufferAttribute(stream, 4, i * 4))
  const triangles = (geometry.index?.count ?? geometry.attributes.position.count) / 3
  const mesh = new T.Mesh(geometry, material)
  mesh.name = material.name
  mesh.visible = false
  mesh.frustumCulled = false
  mesh.renderOrder = order
  geometry.instanceCount = 0
  parent.add(mesh)
  function flush(count: number) {
    if (count > capacity) throw RangeError('Window buffer capacity exceeded')
    mesh.visible = count > 0
    geometry.instanceCount = count
    if (count > 0) {
      stream.clearUpdateRanges()
      stream.addUpdateRange(0, count * stride)
      stream.needsUpdate = true
    }
    return { calls: Number(count > 0), triangles: count * triangles, bytes: count * stride * 4 }
  }
  function dispose() {
    releaseDrawResources([() => mesh.removeFromParent(), geometry, material])
  }
  return { data, flush, dispose, poolBytes: data.byteLength + staticBytes }
}

export function additive(name: string) {
  const m = new T.MeshBasicNodeMaterial()
  m.name = name
  m.transparent = true
  m.depthWrite = false
  m.forceSinglePass = true
  m.side = T.DoubleSide
  m.blending = T.AdditiveBlending
  return m
}

// The SC target shader uses a dark underlay to keep the thin illuminated
// strokes legible on bright terrain. The face is horizontal in world space.
const marker = wgslFn<T.Node[]>(`
fn groundTarget(q:vec2f, style:vec4f, paint:vec4f) -> vec4f {
  let t=style.x;
  let tight=saturate(style.y);
  let p=(q*2.-1.)/mix(1.,.62,tight);
  let r=length(p);
  let a=atan2(p.y,p.x+1e-7)*.15915494+.5;
  let outerPhase=fract(a*3.+t*.07);
  let outer=stroke(r-.93,.013)*step(outerPhase,.8)
           +stroke(r-.93,.035)*step(abs(outerPhase-.8),.012);
  let saw=abs(fract(a*28.-t*.15)-.5)*2.;
  let teeth=stroke(r-.8-.055*saw,.01)*step(fract(a*4.-t*.05),.78);
  let inner=stroke(r-.5,.008)*step(fract(a*20.-t*.35),.55);
  let c=vec2f(max(abs(p.x),abs(p.y)),min(abs(p.x),abs(p.y)));
  let diamond=stroke(c.x+c.y-.13,.011);
  let crosshair=stroke(c.y,.007)*step(.2,r)*step(r,.4);
  let chev=stroke(c.x+c.y-.64,.01)*step(c.y,.07)*step(.55,c.x);
  let cell=floor(a*72.)+floor(t*16.)*13.7;
  let jag=mix(markNoise(cell),markNoise(cell+1.),smoothstep(0.,1.,fract(a*72.)))-.5;
  let chase=pow(saturate(sin((a*3.-t*.9)*6.2831853)*.5+.5),14.)
           +pow(saturate(sin((a*2.+t*.6+.3)*6.2831853)*.5+.5),22.);
  let sparks=stroke(r-.93-jag*.085,.011)*saturate(chase);
  let lines=saturate(outer+teeth*.85+inner*.7+diamond+crosshair*.8+chev*.9);
  let disc=1.-smoothstep(.96,1.,r);
  let fill=.07*disc*(.35+.65*r*r);
  let lit=vec3f(.35,.8,2.4)*(lines*(.85+.15*sin(t*5.))+fill)*(1.+1.8*tight)
         +vec3f(2.2,2.6,3.2)*(sparks+lines*tight*.8);
  let under=.32*disc*(.25+.75*saturate(lines+sparks));
  return vec4f(lit*paint.rgb*paint.w,under*saturate(paint.w));
}
fn markNoise(x:f32) -> f32 {return fract(sin(x*127.1)*43758.5453);}
fn stroke(d:f32,w:f32) -> f32 {
  let aa=fwidth(d)+1e-4;
  return 1.-smoothstep(w-aa,w+aa,abs(d));
}`)

const ring = wgslFn<T.Node[]>(`
fn band(q:vec2f,style:vec4f,paint:vec4f)->vec3f {
  let p=q*2.-1.;
  let d=length(p)-.927;
  let t=style.x;
  let angle=atan2(p.y,p.x);
  let focus=saturate(style.y);
  let tooth=cos(51.*angle-t*5.);
  let flow=sin(angle*4.+t*3.4)+.43*sin(angle*9.-t*4.1);
  let core=stroke(d-.006*tooth,.006+.007*focus);
  let sleeve=exp2(-d*d*680.);
  let rim=.45*stroke(abs(d)-.046,.003);
  return paint.rgb*paint.w*(rim+core*(1.25+.32*flow)+sleeve*(.36+.18*flow))*(1.+focus);
}
fn stroke(d:f32,w:f32)->f32 {
  let aa=fwidth(d)+1e-4;
  return 1.-smoothstep(w-aa,w+aa,abs(d));
}`)

const orb = wgslFn<T.Node[]>(`
fn sphereGlow(n:vec3f,v:vec3f,style:vec4f,paint:vec4f)->vec3f {
  let t=style.x;
  let face=saturate(dot(normalize(n),normalize(v)));
  let fresnel=pow(1.-face,2.);
  let focus=saturate(style.y);
  let band=sin(n.y*21.+sin(n.z*7.+t*3.)+n.x*5.-t*2.);
  let filaments=pow(saturate(.5+.5*band),6.);
  let centre=pow(face,7.)*(.48+focus);
  let brightness=.26+centre+1.72*fresnel+.29*filaments;
  return paint.rgb*paint.w*brightness*(1.+.55*focus);
}`)

export function windowPrimitive(shape: Shape, projected = false) {
  const material = additive('VFX ' + shape)
  const style = attribute('fxStyle', 'vec4')
  const paint = attribute('fxPaint', 'vec4')
  if (!projected) {
    const place = attribute('fxPlacement', 'vec4')
    material.positionNode = positionGeometry.mul(place.w).add(place.xyz)
  } else material.name += ' · ground'
  let primitive: T.BufferGeometry
  if (shape === 'orb') {
    primitive = new T.SphereGeometry(1, 32, 16)
    material.side = T.FrontSide
    material.colorNode = orb(normalWorld, cameraPosition.sub(positionWorld), style, paint) as T.Node<'vec3'>
  } else {
    if (shape === 'reticle') {
      primitive = projected ? new T.PlaneGeometry(2, 2, 32, 32) : new T.PlaneGeometry(2, 2)
      material.blending = T.CustomBlending
      material.blendSrc = T.OneFactor
      material.blendDst = T.OneMinusSrcAlphaFactor
      material.colorNode = marker(uv(), style, paint) as T.Node<'vec4'>
    } else {
      primitive = new T.RingGeometry(0.85, 1, 96, projected ? 4 : 1)
      material.colorNode = ring(uv(), style, paint) as T.Node<'vec3'>
    }
    material.polygonOffset = true
    material.polygonOffsetFactor = -1
    material.polygonOffsetUnits = -1
    primitive.rotateX(-Math.PI / 2)
  }
  return { primitive, material }
}

export function meshBatch(root: T.Group, shape: Shape, capacity: number) {
  const { primitive, material } = windowPrimitive(shape)
  const batch = geometryBatch(root, primitive, material, ['fxPlacement', 'fxStyle', 'fxPaint'], capacity, 2)
  let count = 0
  function add(center: Vec3, size: number, age: number, focus: number, tint: Vec3, gain: number) {
    const i = count++ * 12,
      d = batch.data
    d.set(center, i)
    d[i + 3] = size
    d[i + 4] = age
    d[i + 5] = focus
    d.set(tint, i + 8)
    d[i + 11] = gain
  }
  function finish() {
    const result = batch.flush(count)
    count = 0
    return result
  }
  return {
    add,
    finish,
    abort: () => {
      count = 0
    },
    dispose: batch.dispose,
    poolBytes: batch.poolBytes,
  }
}
