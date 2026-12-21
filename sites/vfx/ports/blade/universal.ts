import * as T from 'three/webgpu'
import {
  attribute,
  float,
  cameraProjectionMatrix,
  cameraViewMatrix,
  Fn,
  uniform,
  varyingProperty,
  vec4,
  wgslFn,
} from 'three/tsl'
import { bladeLight, bindings, transparent } from './data.ts'
import type { Bank } from './data.ts'

// Each emitter writes three affine rows, RGBA, and a custom stream to a dynamic
// instance buffer. Billboard axes are reconstructed anew for each camera (also in water).
const project = wgslFn<T.Node[]>(`
fn bladeProject(vertex:vec3f,localNormal:vec3f,r0:vec4f,r1:vec4f,r2:vec4f,
  view:mat4x4f,projection:mat4x4f,isQuad:f32)->mat4x4f{
  let centre=vec3f(r0.w,r1.w,r2.w);
  var eye=vec3f(0.);
  var normal=vec3f(0.,0.,1.);
  var world=centre;
  if(isQuad>.5) {
    eye=(view*vec4f(centre,1.)).xyz;
    var shift=vec3f(0.);
    let width=r0.x;
    if(r0.z>0.) {
      let vel=(view*vec4f(r2.xyz,0.)).xyz;
      let along=vel*inverseSqrt(max(1e-10,dot(vel,vel)));
      let tangent=cross(along,eye);
      let side=tangent*inverseSqrt(max(1e-10,dot(tangent,tangent)));
      let extent=width*r0.z+r0.y*length(vel);
      shift=side*width*vertex.y-along*extent*(vertex.x+.5);
    }else if(r0.z<0.){
      let a=r0.y;
      let pos=vec3f(cos(a)*vertex.x+sin(a)*vertex.y,0.,-sin(a)*vertex.x+cos(a)*vertex.y);
      shift=(view*vec4f(pos*width,0.)).xyz;
    }else{
      let cs=cos(r0.y);
      let sn=sin(r0.y);
      let xy=vertex.xy*vec2f(width,r1.x);
      shift=vec3f(cs*xy.x+sn*xy.y,-sn*xy.x+cs*xy.y,0.);
    }
    eye+=shift;
    world+=(transpose(view)*vec4f(shift,0.)).xyz;
  }else{
    world+=vec3f(dot(vertex,r0.xyz),dot(vertex,r1.xyz),dot(vertex,r2.xyz));
    eye=(view*vec4f(world,1.)).xyz;
    let n=vec3f(dot(localNormal,r0.xyz),dot(localNormal,r1.xyz),dot(localNormal,r2.xyz));
    normal=(view*vec4f(n,0.)).xyz;
  }
  return mat4x4f(projection*vec4f(eye,1.),vec4f(eye,world.y),vec4f(normal,0.),vec4f(0.));
}`)

// SC/FX/Universal. Each column of the matrices packs the original serialized
// material fields, so every emitter can share this shader without source variants.
const pixel = wgslFn<T.Node[]>(`
fn bladeUniversal(uvRaw:vec2f,tint:vec4f,custom:vec4f,eye:vec4f,nrm:vec4f,t:f32,depth:f32,
  p:mat4x4f,q:mat4x4f,w:mat4x4f,
  tex:texture_2d<f32>,ts:sampler,cloud:texture_2d<f32>,cs:sampler,maskTex:texture_2d<f32>,ms:sampler)->vec4f{
  let facing=dot(normalize(nrm.xyz),normalize(-eye.xyz));
  if((w[3].z==1. && facing>=0.) || (w[3].z==2. && facing<0.)){discard;}
  let uv0=select(uvRaw,uvRaw*.5+vec2f(fract(custom.z*.5),floor(custom.z*.5)*.5),custom.z>=0.);
  var warp=vec2f(0.);
  if(q[2].z>0.){
    let duv=uv0*w[0].xy+t*w[0].zw;
    warp=(vec2f(textureSample(cloud,cs,duv).r,textureSample(cloud,cs,duv.yx+.37).r)-.5)*q[2].z;
  }
  let uvMain=vec2f(uv0.x,uv0.y+uv0.x*q[2].x)*q[0].xy+q[0].zw*t+vec2f(custom.y,0.)+warp;
  // Preserve the narrow white crest and tapered ends on the stretched sparks.
  let v=pow(max(textureSampleBias(tex,ts,uvMain,q[3].x).r,0.),q[2].y);
  var mask=1.;
  if(q[2].w>.5){mask=textureSample(maskTex,ms,uv0+warp*.5).r;}
  let widths=q[1];
  let distance=vec4f(uv0.x,1.-uv0.x,uv0.y,1.-uv0.y);
  let fade=select(vec4f(1.),saturate(distance/max(widths,vec4f(1e-4))),widths>vec4f(1e-4));
  mask*=fade.x*fade.y*fade.z*fade.w;
  let intensity=p[0].w*custom.w;
  var rgb=mix(p[1].xyz,p[0].xyz,smoothstep(p[3].x,p[3].y,v))*intensity*tint.rgb;
  var alpha=saturate(v*p[3].z)*mask*p[3].w;
  if(w[2].x>0.){
    let soft=w[2].x;
    let amount=saturate(custom.x+w[2].z*(1.-tint.a));
    let suv=uv0*w[1].xy+t*w[1].zw+warp;
    var d=textureSample(cloud,cs,suv).r;
    d=mix(d,saturate(uv0.x*.8+d*.2),w[2].y);
    let thr=mix(-soft,1.+soft,amount);
    let keep=smoothstep(thr-soft,thr+soft,d);
    let band=keep*(1.-smoothstep(thr+soft,thr+soft+max(p[2].w,1e-3),d))*step(.002,amount);
    rgb+=p[2].xyz*band*intensity;
    alpha*=keep*mix(tint.a,1.,w[2].z);
  }else{
    alpha*=tint.a;
  }
  if(w[3].x>0.){
    alpha*=mix(1.,pow(saturate(abs(facing)),w[3].x),w[3].y);
  }
  if(w[3].w>0.){alpha*=saturate((depth+eye.z)/w[3].w);}
  alpha=saturate(alpha);
  return vec4f(rgb*alpha,alpha);
}`)

function columns(...data: number[][]) {
  const result = new T.Matrix4()
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) result.elements[i * 4 + j] = data[i]?.[j] ?? 0
  return uniform(result)
}
export function batch(
  root: T.Group,
  bank: Bank,
  geoName: string,
  matName: string,
  capacity: number,
  depth?: T.Node,
) {
  const s = bank.surfaces[matName]
  const base = bank.meshes[geoName]
  const geometry = new T.InstancedBufferGeometry()
  for (const [key, value] of Object.entries(base.attributes)) geometry.setAttribute(key, value)
  geometry.setIndex(base.getIndex())
  const buf = new T.InstancedInterleavedBuffer(new Float32Array(capacity * 20), 20)
  buf.setUsage(T.DynamicDrawUsage)
  const keys = ['rowA', 'rowB', 'rowC', 'shade', 'customData']
  keys.forEach((name, i) => geometry.setAttribute(name, new T.InterleavedBufferAttribute(buf, 4, i * 4)))
  geometry.instanceCount = 0
  const mat = transparent(matName, s.DstBlend === 1)
  const isQuad = uniform(+(geoName === 'Quad'))
  const eye = varyingProperty('vec4'),
    normal = varyingProperty('vec4')
  const clock = uniform(0)
  mat.vertexNode = Fn(() => {
    const data = (
      project(
        attribute('position', 'vec3'),
        attribute('normal', 'vec3'),
        attribute('rowA', 'vec4'),
        attribute('rowB', 'vec4'),
        attribute('rowC', 'vec4'),
        cameraViewMatrix,
        cameraProjectionMatrix,
        isQuad,
      ) as T.Node<'mat4'>
    ).toVar()
    eye.assign(data.mul(vec4(0, 1, 0, 0)))
    normal.assign(data.mul(vec4(0, 0, 1, 0)))
    return data.mul(vec4(1, 0, 0, 0))
  })()
  const scroll = (st: number[] | undefined, off: number[]) => [st?.[0] ?? 1, st?.[1] ?? 1, off[0], off[1]]
  const p = columns(
    [...s.Color.slice(0, 3), s.Intensity],
    s.ColorDark,
    [...s.EdgeColor.slice(0, 3), s.EdgeWidth],
    [s.RampLow, s.RampHigh, s.AlphaBoost, s.Alpha * s.Color[3]],
  )
  const q = columns(
    scroll(s.MainTexST, s.MainScroll),
    [s.FadeU[0], s.FadeU[1], s.FadeV[0], s.FadeV[1]],
    [s.MainSkew, s.MainPower, s.UseDistort * s.Distort, +!!s.MaskTex],
    [s.MainTex === 'Spark' ? -1.55 : 0],
  )
  const w = columns(
    scroll(s.DistortTexST, s.DistortScroll),
    scroll(s.DissolveTexST, s.DissolveScroll),
    [s.UseDissolve * s.DissolveSoft, s.DissolveDir, s.DissolveByAlpha],
    [s.UseFresnel * s.FresnelPower, s.FresnelAlpha, s.Cull, s.UseSoft * s.SoftDistance],
  )
  mat.fragmentNode = bladeLight(
    pixel(
      attribute('uv', 'vec2'),
      attribute('shade', 'vec4'),
      attribute('customData', 'vec4'),
      eye,
      normal,
      clock,
      s.UseSoft && depth ? depth : float(1e5),
      p,
      q,
      w,
      ...bindings(bank.maps[s.MainTex]),
      ...bindings(bank.maps.NoiseCloud),
      ...bindings(bank.maps.GlowSoft),
    ),
  )
  const mesh = new T.Mesh(geometry, mat)
  mesh.name = 'Blade | ' + geoName + ' ' + matName
  mesh.frustumCulled = false
  mesh.renderOrder = s.Queue
  root.add(mesh)
  const data = buf.array
  let count = 0
  function begin() {
    count = 0
  }
  function instance() {
    if (count >= capacity) throw Error('Blade instance buffer overrun at ' + mesh.name)
    return count++ * 20
  }
  function end(t: number) {
    mesh.visible = count > 0
    if (!mesh.visible) return
    clock.value = t
    geometry.instanceCount = count
    buf.clearUpdateRanges()
    buf.addUpdateRange(0, count * 20)
    buf.needsUpdate = true
  }
  return {
    data,
    begin,
    instance,
    end,
    dispose() {
      mesh.removeFromParent()
      geometry.dispose()
      mat.dispose()
    },
  }
}

export type Batch = ReturnType<typeof batch>
