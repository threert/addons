import * as T from 'three/webgpu'
import {
  cameraFar,
  cameraNear,
  cameraPosition,
  perspectiveDepthToViewZ,
  positionGeometry,
  sampler,
  screenCoordinate,
  screenUV,
  texture,
  uniform,
  vec4,
  viewportDepthTexture,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import type { Host, Frame } from '../../stage/cast.ts'
import { V3, ease, sat, surface } from './stream.ts'
import type { V } from './stream.ts'

function inkGrain() {
  const canvas = document.createElement('canvas')
  const w = (canvas.width = 256),
    h = (canvas.height = 96)
  const ctx = canvas.getContext('2d')!
  const buf = ctx.createImageData(w, h)
  const F = Math.fround,
    tau = 2 * Math.PI
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const arg = F(F(x * F(127.1)) + y * F(311.7))
      const turns = arg * F(1 / tau)
      const step = 2 ** (Math.floor(Math.log2(turns || 1)) - 23)
      const angle = Math.floor(turns / step) * step
      const v = F(F(Math.sin(angle * tau)) * F(43758.5453))
      const i = 4 * (x + y * w)
      buf.data[i] = (v - Math.floor(v)) * 255
      buf.data[i + 3] = 255
    }
  ctx.putImageData(buf, 0, 0)
  const grain = new T.CanvasTexture(canvas)
  grain.flipY = grain.generateMipmaps = false
  grain.wrapS = grain.wrapT = T.RepeatWrapping
  grain.minFilter = T.LinearFilter
  return grain
}

// SC/Post_RadialBlur, including the sword's focus rack, prism, ink and paper.
// Reproject all impulses and the focus point for the camera currently looking
// at the arena. The scene texture is copied after the live particle passes.
const optics = wgslFn(/* wgsl */ `
fn swordLens(img:texture_2d<f32>,filt:sampler,tile:texture_2d<f32>,rep:sampler,uv:vec2f,frag:vec2f,eye:f32,viewY:f32,
  cfg:vec4f,ripple:vec4f,blur:vec4f,focus:vec4f,ink:vec4f)->vec4f{
  let aspect=vec2f(cfg.x,1.);
  let mirror=viewY<0.;
  var tap=uv;
  if(ripple.w>0.){
    let d=(uv-ripple.xy)*aspect;
    let r=length(d)+1e-5;
    let x=(r-ripple.z)/max(cfg.y,1e-4);
    tap-=d/r/aspect*(x*exp(-x*x)*2.33*ripple.w);
    let ratio=r/max(ripple.z,.0001);
    if(ratio<1.1&&ratio>.21&&ripple.w>.004&&ripple.z>.02){
      let n=d/r;
      let phase=17.*cfg.z;
      let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
      let edge=(ratio-.78+.057*curl)*6.;
      let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
      let pressure=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
      let border=min(uv,vec2f(1.)-uv)*aspect;
      tap+=pressure/aspect*smoothstep(.001,.036,min(border.x,border.y))*inverseSqrt(1.+dot(pressure,pressure)*2150.);
    }
  }
  var c=textureSampleLevel(img,filt,tap,0.).rgb;
  if(blur.z>.00001){
    let axis=tap-blur.xy;
    let strength=blur.z*saturate(length(axis)/.4);
    let noise=fract(52.9829189*fract(dot(frag,vec2f(.06711056,.00583715))));
    let first=tap+axis*strength*(-.2+noise*.1);
    let second=first+axis*(strength*.12);
    let fringe=(tap-vec2f(.5))*strength*.05;
    for(var j=0u;j<3u;j++){
      let d=fringe*f32(j);
      c[j]=.25*textureSampleLevel(img,filt,first+d,0.)[j]+.75*textureSampleLevel(img,filt,second+d,0.)[j];
    }
  }
  if(!mirror&&focus.z+focus.w>.001){
    let delta=tap-focus.xy;
    let point=delta*aspect;
    let opening=smoothstep(.112,.36,length(point*vec2f(1.,.72)));
    let rack=focus.z;
    let prism=focus.w;
    if(blur.z>.00001){
      let protect=smoothstep(0.,.44,max(rack,prism))*(1.-.76*opening);
      c=mix(c,textureSampleLevel(img,filt,tap,0.).rgb,protect);
    }
    if(opening>.001){
      let r=length(point);
      let outer=smoothstep(.22,.72,r);
      let coc=smoothstep(.16,.66,abs(1.-cfg.w/max(.01,eye)));
      let amount=rack*opening*coc;
      if(amount>.005){
        let scale=((.74+1.63*amount)/1080.)/aspect;
        let a=vec2f(.91,.414)*scale;
        let b=vec2f(-.414,.91)*scale;
        let disk=(textureSampleLevel(img,filt,tap+a,0.).rgb+textureSampleLevel(img,filt,tap-a,0.).rgb+
          textureSampleLevel(img,filt,tap+b,0.).rgb+textureSampleLevel(img,filt,tap-b,0.).rgb)*.25;
        c=mix(c,disk,.81*smoothstep(0.,.77,amount));
      }
      let edge=abs(tap-vec2f(.5))*2.;
      let split=prism*opening*smoothstep(.36,1.,max(edge.x,edge.y))*(.42+.58*outer);
      if(split>.005){
        let off=delta/max(r,.001)*((.67+2.45*split)/1080.);
        let fringe=vec2f(textureSampleLevel(img,filt,tap+off,0.).r,textureSampleLevel(img,filt,tap-off,0.).b);
        let outRB=mix(c.rb,fringe,.69*smoothstep(0.,.79,split));
        c=vec3f(outRB.r,c.g,outRB.g);
      }
    }
  }
  if(ink.x+ink.y>.001){
    let p=tap*aspect;
    let n=inkNoise(tile,rep,p*90.)*.6+inkNoise(tile,rep,p*23.+vec2f(7.3))*.4;
    let blot=inkNoise(tile,rep,p*6.+vec2f(3.1));
    let lum=dot(c,vec3f(.299,.587,.114));
    let thr=.50;
    let rough=.55;
    let grain=textureSampleLevel(tile,rep,frag/vec2f(textureDimensions(tile)),0.).r;
    let x=lum+(n-.5)*thr*rough+(.5-grain)*.037;
    let solid=smoothstep(thr*.95,thr*1.05,x);
    let sky=smoothstep(22.,126.,eye)*ink.x;
    let lightness=mix(lum,lum*select(1.52,1.65,mirror),sky);
    let wash=smoothstep(thr*.22,thr*.8,lightness+(blot-.5)*thr*rough*1.6)*(.30+.25*n);
    // Match the linear range of the two stage passes. The reflected
    // image is filtered again by the wet stone before the main pass.
    let paper=vec3f(1.59,1.389,1.297)*(.97+.06*blot)*select(.88,.65,mirror);
    let washed=mix(paper,vec3f(.012,.012,.018),max(solid,wash*1.08*(1.-solid)));
    let white=vec3f(1.45,1.34,1.44)*select(1.,1.43,mirror);
    let invert=mix(vec3f(.003,.003,.009),white,max(solid,wash*.4*(1.-solid)));
    c=mix(mix(c,washed,ink.x),invert,ink.y);
  }
  // The flash shares the stage grade. Taper the lens exposure towards
  // the rim and roll off emissive peaks through the flash, leaving HDR
  // emission intact for the reflection camera.
  if(ink.z>.001){
    let offset=uv-vec2f(.5);
    let falloff=select(1.-dot(offset,offset)*(.84+.33*ink.z),1.,mirror);
    let gain=1.015+.318*smoothstep(.11,.72,ink.z)-.11*smoothstep(.81,1.,ink.z);
    let light=vec3f(1.58,1.368,1.355)*(gain*falloff);
    if(!mirror){c=mix(c,min(c,vec3f(1.65,1.54,1.49)),smoothstep(.01,.07,ink.z));}
    c=mix(c,light,ink.z);
  }
  return vec4f(c,1.);
}
fn inkNoise(tile:texture_2d<f32>,rep:sampler,p:vec2f)->f32{
  let i=floor(p);
  let a=fract(p);
  let f=a*a*(vec2f(3.)-2.*a);
  return textureSampleLevel(tile,rep,(i+f+vec2f(.5))/vec2f(textureDimensions(tile)),0.).r;
}
`)

type Pulse = { n: number; at: V; power: number; life: number; radius: number }
const activeLens = new WeakMap<object, () => void>()
export function lens(h: Host) {
  const waves: Pulse[] = [],
    pulses: Pulse[] = []
  const ticks = new Map<V, number>()
  let prev = h.samples[0].marks,
    elapsed = 0
  for (const s of h.samples) {
    const m = s.marks,
      n = elapsed
    elapsed += m.clock.y * (m.game.z % 2 === 0 ? 2 : 1)
    ticks.set(m.game, elapsed)
    const pulse = (at: V, power: number, life: number) => pulses.push({ n, at, power, life, radius: 0 })
    const shock = (at: V, power: number, radius: number) => waves.push({ n, at, power, radius, life: 0.45 })
    const lastHit = () =>
      [5, 4, 3, 2, 1, 0].map(i => 'h' + i).find(id => m[id] && m[id + 'K'].y <= 0.017) ?? ''
    if (m.a0 && m.a0K.x === 1 && m.form.z === 4) {
      const at = m[lastHit()] ?? m.a0
      pulse(at, 0.55, 0.35)
      shock(at, 0.11, 9)
    }
    if (m.cadence.y && !prev.cadence.y)
      pulse(
        s.hero
          .clone()
          .addScaledVector(m.dir, 3)
          .add(new V3(0, 0.35, 0)),
        0.21,
        0.125,
      )
    if (prev.flags.z > 0 && m.flags.z === 0) shock(m.cross, 0.11, 10)
    if (m.ult.y === 1 && prev.ult.y !== 1) {
      pulse(m.chest, 0.265, 0.24)
      shock(s.hero, 0.08, 10)
    }
    if (m.a0 && m.a0K.x === 2) {
      pulse(m.goal.clone().add(new V3(0, 1.18, 0)), 0.22, 0.17)
      shock(m[lastHit()] ?? m.goal, 0.07, 12)
    }
    if (m.ult.y === 7 && prev.ult.y !== 7) shock(s.hero, 0.07, 12)
    if (m.ult.y === 11 && prev.ult.y !== 11) {
      shock(m.goal, 0.16, 20)
      pulse(m.goal, 0.9, 0.6)
    }
    prev = m
  }
  const image = viewportTexture(),
    depth = viewportDepthTexture()
  image.value.minFilter = T.LinearFilter
  image.value.magFilter = T.LinearFilter
  const eyeDepth = perspectiveDepthToViewZ(depth, cameraNear, cameraFar).negate()
  const cfg = uniform(new T.Vector4()),
    ripple = uniform(new T.Vector4()),
    blur = uniform(new T.Vector4())
  const focus = uniform(new T.Vector4()),
    ink = uniform(new T.Vector4())
  const mat = surface('Ink wash')
  mat.vertexNode = vec4(positionGeometry.xy, 0, 1)
  const grain = inkGrain(),
    tile = texture(grain)
  mat.fragmentNode = optics(
    image,
    sampler(image),
    tile,
    sampler(tile),
    screenUV,
    screenCoordinate,
    eyeDepth,
    cameraPosition.y,
    cfg,
    ripple,
    blur,
    focus,
    ink,
  )
  mat.depthTest = false
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), mat)
  quad.renderOrder = 924
  quad.frustumCulled = false
  quad.layers.set(2)
  quad.name = mat.name
  h.root.add(quad)
  const point = new V3(),
    local = new V3()
  const off = () => {
    if (activeLens.get(h.state.reflectivity) !== off) return
    h.state.reflectivity.value = 1
    activeLens.delete(h.state.reflectivity)
  }
  h.root.userData.off = off
  function draw(f: Frame) {
    activeLens.set(h.state.reflectivity, off)
    const m = f.marks,
      t = m.ult.x,
      cam = f.camera
    const n = ticks.get(m.game) ?? f.t,
      aspect = cam.aspect,
      focal = 0.5 / Math.tan((cam.fov * Math.PI) / 360)
    function project(v: V) {
      local.copy(v).applyMatrix4(cam.matrixWorldInverse)
      const d = -local.z,
        k = focal / Math.max(0.0001, d)
      return local.set(0.5 + (local.x * k) / aspect, 0.5 - local.y * k, d)
    }
    let w = 0.01,
      dist = 0
    ripple.value.set(0, 0, 0, 0)
    blur.value.set(0, 0, 0, 0)
    focus.value.set(0, 0, 0, 0)
    for (const wave of waves) {
      const k = (n - wave.n) / wave.life
      if (n <= wave.n || k >= 1) continue
      const { x, y, z } = project(wave.at)
      if (z < 0.3) continue
      const radius = Math.min(1.6, (wave.radius * focal) / z)
      ripple.value.set(x, y, radius * (1 - (1 - k) ** 2), wave.power * (1 - k) ** 2)
      w = Math.max(0.012, radius * 0.16)
    }
    for (const pulse of pulses) {
      const k = (n - pulse.n) / pulse.life
      if (n <= pulse.n || k >= 1) continue
      const { x, y, z } = project(pulse.at)
      if (z < 0.03) continue
      blur.value.set(x, y, pulse.power * (1 - k) ** 2, 0)
    }
    if (t >= 0 && t < 5.68 && !m.shade.y) {
      const intro = t < 1.6,
        dance = !intro && t < 3.4
      point.copy(m.chest)
      if (dance) {
        point.lerp(m.goal, 0.4)
        point.y += 0.4 * 1.18
      }
      const peak = dance
        ? Math.exp(-11 * Math.abs(t - 1.6 - m.ult.z * 0.6 - 0.135))
        : Math.exp(-7 * Math.abs(t - 4.34))
      const { x, y, z } = project(point)
      const gain =
        z > cam.near
          ? (1 - ease((Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) - 0.5) / 0.12)) *
            (1 - ease((t - 5.3) / 0.38))
          : 0
      focus.value.set(x, y, gain * (intro ? 0.63 : dance ? 0.21 : 0.31), gain * (0.08 + 0.72 * peak))
      dist = z
    }
    ink.value.set(m.shade.y && t < 4.95 ? 1 : 0, m.shade.y && t >= 4.95 ? 0.86 : 0, sat(m.shade.x) ** 4, 0)
    h.state.reflectivity.value = ink.value.y ? 0.45 : 1
    // Suppress bloom from the full-frame paper between the two impacts.
    h.root.userData.bloom = ink.value.x
      ? 0.004
      : ink.value.y
        ? 0.024
        : ink.value.z
          ? 0.107 - 0.091 * ease(ink.value.z / 0.06)
          : undefined
    // RadialBlurDriver binds focus only on the primary camera. Ripple,
    // pulse and ink globals also run on the mirrored view before the floor.
    const shared = ripple.value.w + blur.value.z + ink.value.x + ink.value.y + ink.value.z
    quad.layers.set(2)
    if (shared > 0.0001) quad.layers.enable(0)
    cfg.value.set(aspect, w, m.game.x, dist)
    quad.visible = shared + focus.value.z + focus.value.w > 0.0001
  }
  function dispose() {
    off()
    if (h.root.userData.off === off) {
      delete h.root.userData.off
      delete h.root.userData.bloom
    }
    ticks.clear()
    quad.removeFromParent()
    quad.geometry.dispose()
    mat.dispose()
    grain.dispose()
    image.value.dispose()
    depth.value.dispose()
  }
  return { draw, dispose }
}
