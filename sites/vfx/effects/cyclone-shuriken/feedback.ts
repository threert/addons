import * as T from 'three/webgpu'
import { attribute, sampler, screenSize, screenUV, uniform, vec4, viewportTexture, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import type { Motion, Rotor } from './motion.ts'
import type { Strikes } from './impacts.ts'
import { managedMap } from './viewport.ts'
import { clamp, TAU } from './data.ts'

// RadialBlurDriver + AirWake. Sample the live high-dynamic-range buffer only
// during a pressure pulse. The centre and width are projected by the live camera.
const optics = wgslFn<T.Node[]>(`
fn bladeOptics(uv:vec2f,pixels:vec2f,ripple:vec4f,pulse:vec4f,clock:f32,depth:f32,
  air:mat4x4f,waves:mat4x4f,actor:vec4f,scene:texture_2d<f32>,s:sampler)->vec4f{
  let aspect=vec2f(pixels.x/pixels.y,1.);
  let d=(uv-ripple.xy)*aspect;
  let dist=length(d)+1e-5;
  let x=(dist-ripple.z)/max(pulse.w,.0001);
  var warped=uv-d/dist/aspect*(x*exp(-x*x)*2.33*ripple.w);
  var offset=vec2f(0.);
  let point=uv*aspect;
  for(var i=0;i<4;i++){
    let field=air[i];
    if(field.w<.00001){continue;}
    let v=(point-field.xy)/max(.002,field.z);
    let rr=dot(v,v);
    if(rr>=1.){continue;}
    let wave=waves[i];
    let exposed=smoothstep(wave.z-.54,wave.z+.23,depth);
    let radial=sqrt(max(1.e-7,rr));
    let n=v/radial;
    let swirl=sin(6.4*v.x+3.6*v.y+wave.x*1.3)*cos(5.8*v.y-2.2*v.x+wave.x*.87);
    let front=radial-wave.y+.082*swirl;
    let compression=exp2(-front*front*36.)-.72*exp2(-52.*(front-.225)*(front-.225));
    let heat=sin(17.*v.y+wave.x*1.84+swirl*2.)*.38+.62*swirl;
    let gate=smoothstep(.083,wave.y*.71,radial)*(1.-smoothstep(.78,1.,radial));
    offset+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*field.w;
  }
  if(ripple.w>.004 && ripple.z>.02){
    let ratio=dist/ripple.z;
    if(ratio<1.1 && ratio>.21){
      let n=d/dist;
      let phase=17.*clock;
      let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
      let edge=(ratio-.78+.057*curl)*6.;
      let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
      offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
    }
  }
  let edgeDist=min(uv,1.-uv)*aspect;
  var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
  if(actor.w>.25){
    let scale=vec2f(1.,.49)/max(.005,actor.z);
    let nearHero=(point-actor.xy)*scale;
    gain*=smoothstep(.61,1.26,min(length(nearHero),length(nearHero+offset*scale)));
  }
  warped+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
  if(pulse.z<.00001){return textureSampleLevel(scene,s,warped,0.);}
  let delta=warped-pulse.xy;
  let strength=pulse.z*saturate(length(delta)/.4);
  let noise=fract(52.9829189*fract(dot(uv*pixels,vec2f(.06711056,.00583715))));
  let fringe=(warped-.5)*(.05*strength);
  let a=warped+delta*strength*(-.2+.1*noise);
  let b=a+delta*strength*.12;
  let rgb=vec3f(
    textureSampleLevel(scene,s,a,0.).r+3.*textureSampleLevel(scene,s,b,0.).r,
    textureSampleLevel(scene,s,a+fringe,0.).g+3.*textureSampleLevel(scene,s,b+fringe,0.).g,
    textureSampleLevel(scene,s,a+2.*fringe,0.).b+3.*textureSampleLevel(scene,s,b+2.*fringe,0.).b);
  return vec4f(rgb*.25,1.);
}`)

// RadialBlurDriver advances on unscaled time during hit stops. The motion
// track carries game time. Recover its different short time constants from
// the advancing fronts at summon, release, arrival and the finishing strike.
function opticalAge(elapsed: number, baseRate: number, hold: number, recovery: number, initial = 1 / 60) {
  return initial + elapsed * baseRate + hold * (1 - Math.exp(-elapsed * recovery))
}
function screenPulse(root: T.Group, m: Motion, pulses: Strikes, depth: T.Node, pressure: number) {
  if (pressure <= 0) return { draw() {}, dispose() {} }
  const mat = new T.NodeMaterial()
  mat.name = 'Blade | pressure and dispersion'
  mat.transparent = true
  mat.blending = T.NoBlending
  mat.depthTest = false
  mat.depthWrite = false
  mat.fog = false
  const live = managedMap(new T.FramebufferTexture(1, 1))
  const map = live.map
  map.magFilter = map.minFilter = T.LinearFilter
  const scene = viewportTexture(screenUV, null, map)
  const ripple = uniform(new T.Vector4()),
    pulse = uniform(new T.Vector4()),
    clock = uniform(0)
  const air = uniform(new T.Matrix4()),
    waves = uniform(new T.Matrix4()),
    actor = uniform(new T.Vector4())
  mat.vertexNode = vec4(attribute('position', 'vec3'), 1)
  mat.fragmentNode = optics(
    screenUV,
    screenSize,
    ripple,
    pulse,
    clock,
    depth,
    air,
    waves,
    actor,
    scene,
    sampler(scene),
  )
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), mat)
  mesh.name = mat.name
  mesh.renderOrder = 10000
  mesh.frustumCulled = false
  mesh.layers.set(2)
  root.add(mesh)
  const p = new T.Vector3()
  return {
    draw(f: Frame, state: Rotor) {
      const camera = f.camera
      const t = f.t
      const final = t >= m.burst,
        cut = t >= m.cut,
        launch = t >= m.launch
      const begin = final ? m.burst : cut ? m.cut : launch ? m.launch : 0
      const elapsed = t - begin
      // SC's finishing shock also acts on the live planar reflection. Apply
      // it there before the floor is shaded, then again to the main camera.
      mesh.layers.set(final ? 0 : 2)
      const dt = final
        ? opticalAge(elapsed, 1.54, 0.11, 45, 0.02)
        : cut
          ? opticalAge(elapsed, 2, 0.1333, 83)
          : launch
            ? opticalAge(elapsed, 2, 0.05, 24)
            : opticalAge(elapsed, 2.5, 0.297, 45)
      const hasWake = pulses.some(s => t >= s.t && t < s.t + 0.31 / 1.16)
      mesh.visible = t >= 0 && (dt < 0.45 || hasWake)
      if (!mesh.visible) return
      const world = final || cut ? m.target : launch ? m.source : m.summon.p
      const radius = final ? m.wave.r * 1.2 : cut ? m.radius * 2.2 : launch ? 14 : 5
      const strength = final ? 0.13 : cut ? 0.09 : launch ? 0.05 : 0.04
      const k = (1 - clamp(dt / 0.45)) ** 2
      p.copy(world).applyMatrix4(camera.matrixWorldInverse)
      const r = Math.min(1.6, (radius * 0.5 * camera.projectionMatrix.elements[5]) / Math.max(0.3, -p.z))
      const valid = p.z < -0.3
      p.applyMatrix4(camera.projectionMatrix)
      ripple.value.set(0.5 + 0.5 * p.x, 0.5 - 0.5 * p.y, r * (1 - k), valid ? strength * k * pressure : 0)
      const blur = final ? 0.37 : cut ? 0.45 : launch ? 0.6 : 0
      const duration = final ? 0.32 : cut ? 0.35 : 0.4
      p.copy(m.target).applyMatrix4(camera.matrixWorldInverse)
      const sign = p.z < 0 ? 1 : -1
      p.applyMatrix4(camera.projectionMatrix)
      pulse.value.set(
        Math.max(-0.5, Math.min(1.5, 0.5 + 0.5 * p.x * sign)),
        Math.max(-0.5, Math.min(1.5, 0.5 - 0.5 * p.y * sign)),
        blur * (1 - clamp(dt / duration)) ** 2 * pressure,
        Math.max(0.012, 0.16 * r),
      )
      clock.value = state.time
      air.value.elements.fill(0)
      waves.value.elements.fill(0)
      actor.value.set(0, 0, 0, 0)
      const focal = 0.5 * camera.projectionMatrix.elements[5]
      let kField = 0
      for (const strike of pulses) {
        const age = t - strike.t
        const phase = clamp((age * 1.16) / 0.31)
        if (age < 0 || phase >= 1 || kField >= 16) continue
        p.copy(strike.p).applyMatrix4(camera.matrixWorldInverse)
        const z = -p.z
        if (z < 0.65) continue
        const span = (0.23 + phase * (2 - phase)) * strike.r * 1.58
        const size = Math.min(0.38, (span * focal) / z)
        if (size < 0.004) continue
        const power = 7.4 * (1 - phase * phase)
        p.applyMatrix4(camera.projectionMatrix)
        const a = air.value.elements,
          b = waves.value.elements
        a[kField] = camera.aspect * (0.5 + 0.5 * p.x)
        a[kField + 1] = 0.5 - 0.5 * p.y
        a[kField + 2] = size
        a[kField + 3] =
          Math.min(0.024, (1.96 * power) / 1080, 0.29 * size) * clamp((z - 0.65) / 1.65) * pressure
        b[kField] = age * 22 + strike.seed
        b[kField + 1] = 0.48 + 0.18 * phase
        b[kField + 2] = z - 0.72 * span
        kField += 4
      }
      if (kField) {
        p.copy(f.hero).y += 0.74
        p.applyMatrix4(camera.matrixWorldInverse)
        const z = -p.z
        if (z > 0.25) {
          p.applyMatrix4(camera.projectionMatrix)
          actor.value.set(
            camera.aspect * (0.5 + 0.5 * p.x),
            0.5 - 0.5 * p.y,
            Math.min(0.226, (0.57 * focal) / z),
            z,
          )
        }
      }
    },
    dispose() {
      live.dispose()
      mesh.geometry.dispose()
      mat.dispose()
    },
  }
}

export function feedback(root: T.Group, m: Motion, h: Host, pulses: Strikes, depth: T.Node) {
  const post = screenPulse(root, m, pulses, depth, T.MathUtils.clamp(h.params.pressure ?? 1, 0, 1.5))
  const violet = new T.Vector3(0.42, 0.34, 1)
  const cyan = new T.Vector3(0.22, 0.86, 1)
  const white = new T.Vector3(0.7, 0.95, 1)
  const point = new T.Vector3()
  function light(index: number, p: T.Vector3, color: T.Vector3, gain: number, range: number) {
    if (!h.state || gain <= 0) return
    const i = index * 4,
      l = h.state.lamps.value.elements,
      c = h.state.colors.value.elements
    l[i] = p.x
    l[i + 1] = p.y
    l[i + 2] = p.z
    l[i + 3] = 1 / (range * range)
    c[i] = color.x * gain
    c[i + 1] = color.y * gain
    c[i + 2] = color.z * gain
  }
  return {
    draw(f: Frame, rotor: Rotor) {
      post.draw(f, rotor)
      if (!h.state) return
      const t = f.t,
        summon = clamp(1 - t / 0.3)
      const flash = t >= m.full ? clamp(1 - (t - m.full) / 0.45) : 0
      const launch = t >= m.launch ? clamp(1 - (t - m.launch) / 0.4) : 0
      const final = t >= m.burst ? clamp(1 - (t - m.burst) / 0.5) : 0
      const shine = Math.max(summon, flash, launch, final)
      const active = t < m.burst && t > 0.175
      const vortex = t >= m.vortexStart && t < m.burst
      const cut = t >= m.cut && t < m.burst
      const power =
        (active ? 8.575 * (0.9 - 0.1 * Math.cos((TAU * (t - 0.175)) / 0.5)) : 0) +
        (vortex ? 9 * (0.9 - 0.1 * Math.cos((TAU * (t - m.vortexStart)) / 0.4)) : 0)
      const extra = cut ? 12 * (0.8 - 0.2 * Math.cos((TAU * (t - m.cut)) / 0.15)) : 0
      light(0, rotor.p, cyan, power + extra, cut ? 20 : vortex ? 22 : 9)
      if (t >= m.groundStart && t < m.launch) {
        point.copy(m.ground).y += 0.5
        light(1, point, violet, 5 * (0.7 + 0.24 * Math.sin((TAU * (t - m.groundStart)) / 0.25)), 8)
      }
      const bright = summon ? m.summon.p : launch ? m.source : final ? m.target : m.flash.p
      light(
        2,
        bright,
        white,
        30 * summon + 30 * flash + 22 * launch + 70 * final,
        final || flash ? 40 : launch ? 28 : 16,
      )
      let latest: Motion['hits'][number] | undefined
      for (const hit of m.hits) if (hit.t <= t) latest = hit
      const spark = latest ? clamp(1 - (t - latest.t) / 0.18) : 0
      if (latest) light(3, latest.p, white, 18 * spark, 12)
      h.state.charge.value = shine * 1.4 + 0.4 * spark + (vortex ? 0.65 : active ? 0.36 : 0)
      h.state.target.value.copy(shine > 0.35 ? bright : rotor.p)
      h.state.lightColor.value.copy(cyan)
    },
    dispose: post.dispose,
  }
}
