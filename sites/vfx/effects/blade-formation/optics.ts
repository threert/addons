import * as T from 'three/webgpu'
import {
  positionGeometry,
  sampler,
  screenCoordinate,
  screenUV,
  uniform,
  vec4,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { surface } from './shaders.ts'
import type { Clock } from './shaders.ts'

const imagePass = wgslFn(/* wgsl */ `
fn courtLens(img:texture_2d<f32>, filt:sampler, uv:vec2f, frag:vec2f, depth:f32,
             info:vec4f, fieldA:vec4f, shapeA:vec4f, fieldB:vec4f, shapeB:vec4f,
             ripple:vec4f, blur:vec4f, actor:vec4f) -> vec4f {
  let aspect=vec2f(info.x,1.);
  let p=uv*aspect;
  var tap=uv;
  if(ripple.w>0.){
    let d=(uv-ripple.xy)*aspect;
    let r=length(d)+1e-5;
    let x=(r-ripple.z)/max(info.y,1e-4);
    tap-=d/r/aspect*(x*exp(-x*x)*2.33*ripple.w);
  }
  var offset=courtPressure(p,depth,fieldA,shapeA)+courtPressure(p,depth,fieldB,shapeB);
  if(ripple.w>.004 && ripple.z>.02){
    let delta=p-aspect*ripple.xy;
    let dist=length(delta);
    let ratio=dist/ripple.z;
    if(ratio<1.1 && ratio>.21){
      let n=delta/max(.0001,dist);
      let phase=17.*info.z;
      let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
      let edge=(ratio-.78+.057*curl)*6.;
      let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
      offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
    }
  }
  let edgeDist=min(uv,vec2f(1.)-uv)*aspect;
  var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
  if(actor.w>0.){
    let scale=vec2f(1.,.49)/max(.005,actor.z);
    let nearActor=(p-actor.xy)*scale;
    gain*=smoothstep(.61,1.26,min(length(nearActor),length(nearActor+offset*scale)));
  }
  tap+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
  if(blur.z<.00001) { return vec4f(textureSampleLevel(img,filt,tap,0.).rgb,1.); }
  let axis=tap-blur.xy;
  let strength=blur.z*saturate(length(axis)/.4);
  let noise=fract(52.9829189*fract(dot(frag,vec2f(.06711056,.00583715))));
  let first=tap+axis*strength*(-.2+noise*.1);
  let second=first+axis*(strength*.12);
  let fringe=(tap-vec2f(.5))*strength*.05;
  var c=vec3f(0.);
  for(var i=0u;i<3u;i++) {
    let d=fringe*f32(i);
    c[i]=.25*textureSampleLevel(img,filt,first+d,0.)[i]+.75*textureSampleLevel(img,filt,second+d,0.)[i];
  }
  return vec4f(c,1.);
}
fn courtPressure(p:vec2f, depth:f32, field:vec4f, shape:vec4f) -> vec2f {
  if(field.w<.000001) { return vec2f(0.); }
  let v=(p-field.xy)/max(.002,field.z);
  let rr=dot(v,v);
  if(rr>=1.) { return vec2f(0.); }
  let exposed=smoothstep(shape.x-.54,shape.x+.23,depth);
  let radial=sqrt(max(1.e-7,rr));
  let n=v/radial;
  let clock=shape.y;
  let swirl=sin(6.4*v.x+3.6*v.y+clock*1.3)*cos(5.8*v.y-2.2*v.x+clock*.87);
  let wave=radial-shape.z+.082*swirl;
  let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
  let heat=sin(17.*v.y+clock*1.84+swirl*2.)*.38+.62*swirl;
  let gate=smoothstep(.083,shape.z*.71,radial)*(1.-smoothstep(.78,1.,radial));
  return (n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*field.w;
}
`)

export function optics(h: Host, cue: Clock, depth: T.Node) {
  const framebuffer = viewportTexture()
  framebuffer.value.minFilter = T.LinearFilter
  framebuffer.value.magFilter = T.LinearFilter
  const material = surface('Air wake')
  const fields = [uniform(new T.Vector4()), uniform(new T.Vector4())]
  const shapes = [uniform(new T.Vector4()), uniform(new T.Vector4())]
  const info = uniform(new T.Vector4())
  const ripple = uniform(new T.Vector4())
  const blur = uniform(new T.Vector4())
  const actor = uniform(new T.Vector4())
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = imagePass(
    framebuffer,
    sampler(framebuffer),
    screenUV,
    screenCoordinate,
    depth,
    info,
    fields[0],
    shapes[0],
    fields[1],
    shapes[1],
    ripple,
    blur,
    actor,
  )
  material.depthTest = false
  const screen = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  screen.name = 'Court | impact refraction'
  screen.frustumCulled = false
  screen.renderOrder = 926
  screen.layers.set(2)
  screen.visible = false
  h.root.add(screen)
  const local = new T.Vector3()
  const inverse = new T.Quaternion()
  let count = 0,
    focal = 0,
    aspect = 1
  const eye = new T.Vector3()

  function begin(f: Frame) {
    count = 0
    for (const field of fields) field.value.set(0, 0, 0, 0)
    screen.visible = false
    const camera = f.camera
    inverse.copy(camera.quaternion).invert()
    eye.copy(camera.position)
    aspect = camera.aspect
    focal = 0.5 / Math.tan((camera.fov * Math.PI) / 360)
  }
  function project(pos: T.Vector3, height = 0) {
    local.subVectors(pos, eye)
    local.y += height
    local.applyQuaternion(inverse)
    const dist = -local.z
    const factor = focal / Math.max(0.00001, dist)
    local.set(0.5 * aspect + local.x * factor, 0.5 - local.y * factor, dist)
    return local
  }
  function add(pos: T.Vector3, r: number, age: number, serial: number) {
    const phase = Math.min(1, (age / 0.65) * 1.16)
    const power = 7.4 * (1 - phase * phase)
    if (power < 0.08 || count === fields.length) return
    const span = (0.23 + phase * (2 - phase)) * r * 1.58
    const { x, y, z } = project(pos)
    if (z < 0.65) return
    const radius = Math.min(0.38, (span * focal) / z)
    if (radius < 0.004 || x < -radius || x > aspect + radius || y < -radius || y > 1 + radius) return
    const strength =
      Math.min(0.024, (1.96 * power) / 1080, 0.29 * radius) *
      T.MathUtils.inverseLerp(0.65, 2.3, Math.min(z, 2.3))
    fields[count].value.set(x, y, radius, strength)
    shapes[count].value.set(z - span * 0.72, age * 22 + serial * 17, 0.48 + 0.18 * phase, 0)
    count++
  }
  function finish(f: Frame, center: T.Vector3) {
    const age = cue.value - 6.55 + 1 / 60
    blur.value.set(0, 0, 0, 0)
    ripple.value.set(0, 0, 0, 0)
    let width = 0.05
    if (age >= 1 / 60 && age < 0.45) {
      const { x, y, z } = project(center)
      if (z > 0.3) {
        const rr = Math.min(1.6, (19.2 * focal) / z)
        // RadialBlurDriver is advanced by unscaled time, including hit stop.
        // Keep the recorded envelope, and project a fresh radius and centre.
        const power = f.marks.scRipple4?.x ?? 0.05 * (1 - age / 0.45) ** 2
        ripple.value.set(x / aspect, y, rr * (1 - power / 0.05), power)
        width = Math.max(rr * 0.16, 0.012)
      }
      if (age < 0.29) {
        const p = project(center, 1.5)
        if (p.z > 0.3) blur.value.set(p.x / aspect, p.y, f.marks.scBlur?.x ?? 0.29 * (1 - age / 0.29) ** 2, 0)
      }
    }
    const p = project(f.hero, 0.74)
    if (p.z > 0.25) actor.value.set(p.x, p.y, Math.min(0.226, (0.57 * focal) / p.z), p.z)
    else actor.value.set(0, 0, 0, 0)
    info.value.set(aspect, width, f.marks.game?.x ?? cue.value, 0)
    screen.visible = count > 0 || ripple.value.w > 0.00001 || blur.value.z > 0.00001
  }
  function dispose() {
    framebuffer.value.dispose()
    material.dispose()
    screen.geometry.dispose()
    screen.removeFromParent()
  }
  return { begin, add, finish, dispose }
}
