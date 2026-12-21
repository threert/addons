import * as T from 'three/webgpu'
import {
  cameraPosition,
  positionGeometry,
  sampler,
  screenCoordinate,
  screenUV,
  uniform,
  vec4,
  viewportTexture,
} from 'three/tsl'
import { type Cast, clamp, code, v3 } from './common.ts'
import type { Frame } from '../../stage/cast.ts'

export interface OpticalState {
  t: number
  lens: number[]
  ripple: number[]
  warp: number[]
  soft: number
  sink: number
  shelter: number[]
  blur: number[]
  strength: number
  air: number[]
  actor: number[]
  ends: number[][]
  shapes: number[][]
  depths: number[][]
}

// SC/Post/EF_Post_Blur. Read this frame's HDR scene after transparent emission.
// Coordinates are fractions of viewport height. The image bends and is pulled
// inward during collapse while the foreground silhouette stays at its depth.
const warp = code(`
fn quasarWarp(pos:vec2f,pixel:vec2f,view:vec3f,eye:f32,lens:vec4f,wave:vec4f,eff:vec4f,
              protect:vec4f,clock:vec4f,focus:vec2f,
              air:vec4f,hero:vec4f,centres:mat4x4f,params:mat4x4f,extra:mat4x4f,scene:texture_2d<f32>,smp:sampler)->vec4f{
  if(view.y<-.001){discard;}
  let asp=vec2f(eff.x,1.);
  var uv=pos;
  let gate=select(1.,smoothstep(.82*eff.z,max(.95*eff.z,.00001),eye),eff.z>0.);
  if(lens.w>0. && gate>.0001){
    let d=(pos-lens.xy)*asp;
    let r=length(d)+1e-5;
    let R=max(.0001,lens.z);
    let fall=saturate(1.-r/(R*8.));
    let soft=clock.x*R;
    var k=min(lens.w*gate*R*R/(r*r+soft*soft)*fall*fall,.985);
    var twist=eff.w*min(R/r,1.6)*fall*fall*gate;
    twist+=sin(clock.y*2.6-r/R*5.)*.09*min(R/r,1.)*fall*saturate(eff.w*4.);
    if(clock.z>0.){
      let h=r/R;
      let focus=exp2(-.53*h*h);
      let border=min(min(pos.x,1.-pos.x)*asp.x,min(pos.y,1.-pos.y));
      let sink=clock.z*smoothstep(.004,.175,border)*gate;
      twist+=sink*(.32*focus+1.49*exp2(-1.72*h*h));
      k=mix(k,-.83*focus,sink);
    }
    let p=d*(1.-k);
    let cs=cos(twist);
    let sn=sin(twist);
    uv=lens.xy+vec2f(p.x*cs-p.y*sn,p.x*sn+p.y*cs)/asp;
    if(protect.w>0.){
      let m=asp*vec2f(.84,1.)/max(.001,protect.z);
      let a=length((pos-protect.xy)*m);
      let b=length((uv-protect.xy)*m);
      let shelter=1.-smoothstep(1.02,1.74,min(a,b));
      uv=mix(uv,pos,shelter*smoothstep(0.,.08,clock.z));
    }
  }
  // AirWake. All events in this recording are spherical pulses. Each pair
  // packs centre, radius, front depth, amplitude, phase and wave position.
  var wake=vec2f(0.);
  for(var i=0;i<i32(air.x);i++){
    var b=extra[0];
    var s=extra[1];
    if(i<4){ b=centres[i]; s=params[i]; }
    let offset=(pos*asp-b.xy)/max(.002,b.z);
    let rr=dot(offset,offset);
    if(rr>=1.){continue;}
    let d=sqrt(max(1e-7,rr));
    let n=offset/d;
    let seen=smoothstep(b.w-.54,b.w+.23,select(1e5,eye,air.z>.5));
    let swirl=sin(6.4*offset.x+3.6*offset.y+s.y*1.3)*cos(5.8*offset.y-2.2*offset.x+s.y*.87);
    let x=d-s.z+.082*swirl;
    let compression=exp2(-36.*x*x)-.72*exp2(-52.*(x-.225)*(x-.225));
    let heat=sin(17.*offset.y+s.y*1.84+swirl*2.)*.38+.62*swirl;
    let hit=smoothstep(.083,s.z*.71,d)*(1.-smoothstep(.78,1.,d));
    wake+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*hit*seen*s.x;
  }
  if(wave.w>0.){
    let d=(pos-wave.xy)*asp;
    let r=length(d)+1e-5;
    let x=(r-wave.z)/max(eff.y,1e-4);
    uv-=d/r/asp*(x*exp(-x*x)*2.33*wave.w);
    // Secondary refraction on the inside of the expanding AirWake front.
    if(wave.w>.004 && wave.z>.02){
      let rate=r/wave.z;
      if(rate>.21 && rate<1.1){
        let n=d/r;
        let phase=17.*clock.y;
        let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
        let edge=(rate-.78+.057*curl)*6.;
        let fade=smoothstep(.004,.039,wave.w)*smoothstep(.026,.135,wave.z);
        wake+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
      }
    }
  }
  let border=min(pos,1.-pos)*asp;
  var cover=smoothstep(.001,.036,min(border.x,border.y))*air.y;
  if(hero.w>0.){
    let metric=vec2f(1.,.49)/max(.005,hero.z);
    let a=(pos*asp-hero.xy)*metric;
    cover*=smoothstep(.61,1.26,min(length(a),length(a+wake*metric)));
  }
  uv+=wake/asp*(cover*inverseSqrt(1.+dot(wake,wake)*2150.));
  let v=uv-focus;
  let s=clock.w*saturate(length(v)/.4);
  if(s<.00001){return vec4f(textureSampleLevel(scene,smp,uv,0.).rgb,1.);}
  let jitter=fract(52.982*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let fringe=(uv-.5)*s*.05;
  let a=uv+v*((-.20+.10*jitter)*s);
  let b=a+v*(.12*s);
  var c:vec3f;
  c.r=.25*textureSampleLevel(scene,smp,a,0.).r+.75*textureSampleLevel(scene,smp,b,0.).r;
  c.g=.25*textureSampleLevel(scene,smp,a+fringe,0.).g+.75*textureSampleLevel(scene,smp,b+fringe,0.).g;
  c.b=.25*textureSampleLevel(scene,smp,a+2.*fringe,0.).b+.75*textureSampleLevel(scene,smp,b+2.*fringe,0.).b;
  return vec4f(c,1.);
}
`)

// Parameter edits may finish creating the new effect before the old one
// gets disposed. The camera must retain this channel until its last user.
const compositeChannel = 29
const cameraUsers = new WeakMap<T.Camera, { active: number; restore: boolean }>()
function useComposite(camera: T.Camera) {
  const usage = cameraUsers.get(camera) ?? { active: 0, restore: camera.layers.isEnabled(compositeChannel) }
  cameraUsers.set(camera, usage)
  usage.active++
  camera.layers.enable(compositeChannel)
  return () => {
    if (--usage.active) return
    if (!usage.restore) camera.layers.disable(compositeChannel)
    cameraUsers.delete(camera)
  }
}

export function optics(cast: Cast, frames?: OpticalState[]) {
  const lens = uniform(new T.Vector4()),
    wave = uniform(new T.Vector4()),
    eff = uniform(new T.Vector4())
  const protect = uniform(new T.Vector4()),
    clock = uniform(new T.Vector4())
  const target = new T.Vector4(),
    look = new T.Vector2()
  const hdr = viewportTexture()
  const focus = uniform(new T.Vector2()),
    air = uniform(new T.Vector4()),
    hero = uniform(new T.Vector4())
  const centres = uniform(new T.Matrix4()),
    params = uniform(new T.Matrix4()),
    extra = uniform(new T.Matrix4())
  const material = cast.material(
    'Tidal distortion',
    warp(
      screenUV,
      screenCoordinate,
      cameraPosition,
      cast.eye,
      lens,
      wave,
      eff,
      protect,
      clock,
      focus,
      air,
      hero,
      centres,
      params,
      extra,
      hdr,
      sampler(hdr),
    ),
    'post',
  )
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.depthTest = false
  const quad = cast.mesh(new T.PlaneGeometry(2, 2), material, 31500)
  const release = useComposite(cast.host.camera)
  quad.layers.set(compositeChannel)
  quad.userData.threeRTComposite = true
  cast.hold({
    dispose() {
      release()
      hdr.value.dispose()
    },
  })
  // Scale only the gravity component after either camera path has projected
  // the event. The pressure wave and motion blur remain independent.
  const deflection = cast.host.params.deflection ?? 1
  function tuneLens() {
    if (deflection === 1) return
    lens.value.w *= deflection
    eff.value.w *= deflection
    clock.value.z = clamp(clock.value.z * deflection)
  }
  const point = v3()
  function project(cam: T.PerspectiveCamera, p: T.Vector3, rad: number, v: T.Vector4) {
    point.copy(p).applyMatrix4(cam.matrixWorldInverse)
    const z = -point.z
    if (z < 0.02) {
      v.set(0, 0, 0, 0)
      return z
    }
    point.applyMatrix4(cam.projectionMatrix)
    v.set(0.5 + 0.5 * point.x, 0.5 - 0.5 * point.y, (0.5 * cam.projectionMatrix.elements[5] * rad) / z, 1)
    return z
  }
  return (
    f: Frame,
    p: T.Vector3,
    radius: number,
    strength: number,
    twist: number,
    soft: number,
    sink: number,
    origin: T.Vector3,
    age: number,
    range: number,
    level: number,
    life: number,
    pulse = 0,
    blurLife = 1,
  ) => {
    const cam = f.camera
    const seconds = f.t + cast.offset,
      index = Math.floor(seconds * 30 + 0.0001)
    const row = frames?.[index]
    // Interpolate the original camera's optical controls during free-running
    // playback. Keep the first instant of a new pulse on its authored tick.
    // Orbiting the camera uses the world-space projections below.
    if (f.source && row && Math.abs(row.warp[0] - cam.aspect) < 0.01) {
      const next = frames?.[index + 1] ?? row
      const u =
        Math.abs(seconds - row.t) < 0.00001 ? 0 : clamp((seconds - row.t) / Math.max(0.00001, next.t - row.t))
      lens.value.fromArray(row.lens)
      wave.value.fromArray(row.ripple)
      eff.value.fromArray(row.warp)
      protect.value.fromArray(row.shelter)
      focus.value.fromArray(row.blur)
      clock.value.set(row.soft, row.air[3], row.sink, row.strength)
      air.value.fromArray(row.air)
      hero.value.fromArray(row.actor)
      if (u > 0) {
        const bothLens = row.lens[3] > 0 && next.lens[3] > 0
        const bothWave = row.ripple[3] > 0 && next.ripple[3] > 0 && next.ripple[2] >= row.ripple[2]
        if (bothLens) {
          lens.value.lerp(target.fromArray(next.lens), u)
          eff.value.z += (next.warp[2] - row.warp[2]) * u
          eff.value.w += (next.warp[3] - row.warp[3]) * u
          clock.value.x += (next.soft - row.soft) * u
          clock.value.z += (next.sink - row.sink) * u
          if (row.shelter[3] && next.shelter[3]) protect.value.lerp(target.fromArray(next.shelter), u)
        }
        if (bothWave) {
          wave.value.lerp(target.fromArray(next.ripple), u)
          eff.value.y += (next.warp[1] - row.warp[1]) * u
        }
        if (row.strength > 0) {
          if (next.strength > 0) focus.value.lerp(look.fromArray(next.blur), u)
          clock.value.w += (next.strength - row.strength) * u
        }
        clock.value.y += (next.air[3] - row.air[3]) * u
      }
      for (let i = 0; i < row.air[0]; i++) {
        const a = row.ends[i],
          s = row.shapes[i],
          d = row.depths[i]
        const c = i < 4 ? centres.value.elements : extra.value.elements
        const m = i < 4 ? params.value.elements : extra.value.elements
        const j = i < 4 ? 4 * i : 0,
          k = i < 4 ? 4 * i : 4
        c[j] = a[0]
        c[j + 1] = a[1]
        c[j + 2] = s[0]
        c[j + 3] = d[0] - 0.72 * d[2]
        m[k] = s[2]
        m[k + 1] = s[3]
        m[k + 2] = d[3]
        m[k + 3] = 0
      }
      tuneLens()
      quad.visible = !!(lens.value.w || row.ripple[3] || row.strength || row.air[0])
      return
    }
    air.value.set(0, 1, 1, cast.host.state.time.value)
    hero.value.set(0, 0, 0, 0)
    const lensZ = project(cam, p, radius, lens.value)
    lens.value.z = Math.min(lens.value.z, 0.6)
    lens.value.w *= strength
    const waveZ = project(cam, origin, range, wave.value)
    const u = clamp(age / life),
      rr = Math.min(wave.value.z, 1.6)
    focus.value.set(wave.value.x, wave.value.y)
    wave.value.z = rr * (1 - (1 - u) ** 2)
    wave.value.w *= age < 0 ? 0 : level * (1 - u) ** 2
    eff.value.set(cam.aspect, Math.max(0.012, rr * 0.16), Math.max(0.5, lensZ - radius), twist)
    project(cam, f.hero, 1.13, protect.value)
    protect.value.z = Math.min(0.265, protect.value.z)
    const blur = age >= 0 && waveZ > 0.02 ? pulse * (1 - clamp(age / blurLife)) ** 2 : 0
    clock.value.set(soft, cast.host.state.time.value, sink, blur)
    tuneLens()
    quad.visible =
      (lens.value.w > 0.0001 && lens.value.z > 0.0001) || wave.value.w > 0.00003 || blur > 0.00003
  }
}
