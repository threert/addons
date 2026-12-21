import * as T from 'three/webgpu'
import { cameraPosition, positionView, positionWorld, sampler, texture, uniform, uv } from 'three/tsl'
import { type Cast, code, lerp, smooth, v3 } from '../../shared/cosmic/common.ts'
import type { Phases } from '../../shared/cosmic/common.ts'
import type { Sample } from '../../stage/cast.ts'

type Swirl = Sample['marks']
function patch(m: Swirl, heights: Float32Array) {
  const { swirlCenter: c, swirlRight: r, swirlForward: f } = m
  const side = Math.sqrt(heights.length)
  const positions: number[] = [],
    coords: number[] = [],
    faces: number[] = []
  const world = v3()
  for (let z = 0, i = 0; z < side; z++)
    for (let x = 0; x < side; x++, i++) {
      const u = x / (side - 1),
        v = z / (side - 1)
      world
        .copy(c)
        .addScaledVector(r, u * 2 - 1)
        .addScaledVector(f, v * 2 - 1)
      positions.push(world.x, heights[i], world.z)
      coords.push(u, v)
      if (!x || !z) continue
      const a = i - side - 1
      faces.push(a, a + 1, i, a, i, i - 1)
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(coords, 2))
  geo.setIndex(faces)
  return geo
}
// The first few ticks precede ImpactCrust's rebake. Keep the undamaged
// surface between the newly cut arms, then project that bed into the wider
// patch while the detonation travels to the floor.
function initialCut(size: number) {
  const h = new Float32Array(size * size)
  for (let i = 0; i < h.length; i++) {
    const u = (2 * (i % size)) / (size - 1) - 1,
      v = (2 * Math.floor(i / size)) / (size - 1) - 1
    const r = Math.hypot(u, v)
    const phase = 3 * Math.atan2(v, u) + 10.3 * r
    const cut = Math.max((1 - Math.cos(phase)) * 1.14 * Math.min(1, r * 3.2), (r - 0.72) * 3.6)
    h[i] = 0.03 - 1.48 * 0.72 * smooth(0, 1, 1 - cut)
  }
  return h
}
function remap(h: Float32Array, size: number, scale: number) {
  const n = Math.sqrt(h.length)
  const out = new Float32Array(size * size)
  for (let i = 0; i < out.length; i++) {
    const x = ((i % size) / (size - 1) - 0.5) * scale + 0.5
    const z = (Math.floor(i / size) / (size - 1) - 0.5) * scale + 0.5
    if (x < 0 || x > 1 || z < 0 || z > 1) {
      out[i] = 0.03
      continue
    }
    const ix = Math.min(n - 2, Math.floor(x * (n - 1))),
      iz = Math.min(n - 2, Math.floor(z * (n - 1)))
    const u = x * (n - 1) - ix,
      v = z * (n - 1) - iz,
      k = iz * n + ix
    out[i] = lerp(lerp(h[k], h[k + 1], u), lerp(h[k + n], h[k + n + 1], u), v)
  }
  return out
}

const ground = code(`
fn quasarFloor(q:vec2f,cam:vec3f,stage:vec4f,noise:texture_2d<f32>,smp:sampler)->vec4f{
  if(cam.y<0.){discard;}
  let r=length(q);
  let a=textureSampleLevel(noise,smp,q*.96,0.).a;
  let b=textureSampleLevel(noise,smp,q*3.7+a*.23,0.).a;
  let c=textureSampleLevel(noise,smp,q*16.+b*.14,0.).a;
  let crack=1.56*(a-.5)+1.17*(b-.5)+.67*(c-.5);
  let rough=r+.12*crack;
  let onset=mix(.95+.05*smoothstep(0.,.36,stage.x),1.,stage.w);
  let alpha=(1.-smoothstep(.54,1.,rough))*min(.995,.923+.094*b)*onset*(1.-smoothstep(.74,1.,stage.x/stage.z));
  let lip=smoothstep(.33,1.,rough)*smoothstep(-.12,.58,crack);
  let ash=vec3f(.035,.010,.009)*(.88+.67*crack)+vec3f(.101,.031,.012)*lip;
  // The cracked substrate picks up the disk, then the ash cloud overhead.
  let pool=exp2(-10.*r*r)*(.85+.23*b);
  let flare=exp2(-stage.x*5.3);
  let albedo=mix(vec3f(.019,.017,.044),vec3f(.019,.026,.065)+vec3f(.19,.14,.23)*flare,stage.w);
  return vec4f((ash+pool*albedo)*alpha,alpha);
}
`)

export const etch = code(`
fn quasarChannel(q:vec2f,world:vec3f,cam:vec3f,depth:f32,dist:f32,stage:vec4f,seed:f32,pigment:vec4f,clock:f32,
    noise:texture_2d<f32>,smp:sampler)->vec4f{
  // This scar is carved below the stage's undisturbed water plane. Keep it
  // behind all opaque objects, including the actor and the flying fragments.
  let obstacle=cam+(world-cam)*(depth/max(.001,dist));
  if(cam.y<0. || (depth<dist-.025 && obstacle.y>.087)){discard;}
  let age=stage.x;
  let grow=stage.y;
  let t=saturate((age-grow)/max(.05,stage.z-grow));
  // Independent grains in world space avoid periodic stripes at shallow angles.
  let cell=vec2u(vec2i(floor(world.xz*87.)));
  var key=cell.x*1664525u+cell.y*1013904223u;
  key=(key^(key>>16u))*2246822519u;
  key=(key^(key>>13u))*3266489917u;
  let salt=f32(key^(key>>16u))*2.3283064e-10;
  let coverRatio=mix(.42,.327,stage.w);
  let feather=.32*smoothstep(.5,1.7,length(fwidth(world.xz))*31.)*stage.w;
  var softCut=vec4f(0.);
  if(salt<coverRatio+feather){
    let plate=textureSampleLevel(noise,smp,q*.5+.5,0.).b;
    let nuv=(q*.5+.5)*1.7+seed*vec2f(3.71,1.93);
    let n=textureSampleLevel(noise,smp,nuv,0.).a;
    let n2=textureSampleLevel(noise,smp,nuv*2.3+.37,0.).a;
    let deep=mix(.3,1.,smoothstep(0.,1.,saturate(age/grow)));
    let cut=deep*plate;
    let shrink=smoothstep(.3,.95,t);
    let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
    let e=smoothstep(th,th+.1,cut+(n-.5)*(.10+.5*shrink))*(1.-smoothstep(.86,.97,t));
    let white=smoothstep(th+.16,th+.34,cut)*.85*mix(1.,.35,shrink);
    let breathe=1.-.3*(.5+.5*sin(clock*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
    let energy=mix(pigment.rgb,vec3f(max(max(pigment.x,pigment.y),pigment.z)*1.15),white);
    var glow=energy*e*3.2*1.7*mix(1.,.6,shrink)*breathe;
    let warm=cut*(1.-smoothstep(.35,.92,t))*(.5+.5*n)*3.;
    glow+=pigment.rgb*warm*.5;
    let gone=smoothstep(.8,1.,t)*1.05;
    let eat=n*.72+cut*.28;
    let left=smoothstep(gone-.06,gone+.02,eat)*step(1e-4,1.05-gone);
    let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,cut);
    glow+=pigment.rgb*ember*.7*(1.-smoothstep(.9,1.,t));
    let dark=smoothstep(.03,.22,cut+(n2-.5)*.1)*.86*left*pigment.w;
    let bed=vec3f(.012,.012,.016)*dark;
    let balance=mix(vec3f(.93,1.,.94),vec3f(.72,.84,.58),stage.w);
    let heat=glow*left*pigment.w*(.33+.43*e)*balance;
    softCut=vec4f(bed+heat,dark);
    if(salt<coverRatio-feather){return softCut;}
  }
  let d=q*1.73+seed*vec2f(4.7,9.2);
  let n=textureSampleLevel(noise,smp,d,0.).a;
  let grit=textureSampleLevel(noise,smp,d*3.71+.37,0.).a;
  let rough=(n-.5)*.14+(grit-.5)*.061;
  let r=length(q);
  let phase=3.*atan2(q.y,q.x+1e-6)+10.3*r;
  let arm=1.-cos(phase+rough*3.);
  let rim=1.-smoothstep(.74,.98,r+rough*.68);
  let heart=1.-smoothstep(.04,.28,r);
  let cover=max(heart,1.-smoothstep(.27,1.24,arm))*rim;
  let core=max(heart*.32,(1.-smoothstep(.002,.054,arm))*(.45+.46*n))*rim;
  let edge=(1.-smoothstep(.03,.28,abs(arm-.54)))*rim*grit;
  let motion=.54+.46*sin(23.*r+age*7.8+n*2.);
  let gate=smoothstep(0.,.16,age)*mix(.39,1.,saturate(age/grow));
  let keep=(1.-smoothstep(.68,1.,t+.27*(.5-n)+.13*(.5-grit)))*(1.-smoothstep(.92,1.,t));
  let cool=1.-smoothstep(.14,.86,t+.23*(.5-grit));
  let visibility=gate*keep;
  let opacity=saturate(cover*.86*(.82+.21*grit)+edge*.26);
  let pulse=exp2(-age*6.7);
  let energy=pigment.rgb*pigment.w;
  let glint=mix(energy,vec3f(1.,.95,.87),.26*pulse);
  var emission=glint*core*(.36+.58*motion+.43*pulse)*3.2+energy*edge*(.39+.61*motion);
  emission+=energy*cover*.5*(.16+.36*pulse)*n;
  let bed=vec3f(.012,.012,.016)*opacity+vec3f(.061,.044,.036)*edge*(1.-cool);
  emission*=mix(vec3f(.85,.95,.91),vec3f(.60,.70,.56),stage.w);
  let scored=vec4f((bed+emission*cool)*visibility,opacity*visibility);
  let halo=smoothstep(coverRatio-feather-.00001,coverRatio+feather+.00001,salt);
  return mix(softCut,scored,halo);
}
`)

export function imprint(cast: Cast, ph: Phases, noise: T.Texture, scale: number, raw: Uint8Array) {
  const scarGlow = cast.host.params.scarGlow ?? 1
  const stages = [cast.at(ph.open + 0.7).marks, cast.at(ph.blast + 0.33).marks]
  const [a, b] = stages
  const bed = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
  const count = a.swirlPatch.x
  const span = count + b.swirlPatch.x
  if (bed.length !== span && bed.length !== 2 * span) throw Error('Invalid vortex height data')
  const age = uniform(new T.Vector4()),
    map = texture(noise),
    coords = uv().mul(2).sub(1)
  const seed = uniform(0),
    pigment = uniform(new T.Vector4())
  const floor = cast.material(
    'Quasar | excavated floor',
    ground(coords, cameraPosition, age, map, sampler(map)),
  )
  const soil = cast.mesh(new T.PlaneGeometry(1, 1), floor, -161)
  soil.position.copy(a.swirlCenter).setY(0.028)
  soil.rotation.x = -Math.PI / 2
  const channels = cast.material(
    'Quasar | scored spiral',
    etch(
      coords,
      positionWorld,
      cameraPosition,
      cast.eye,
      positionView.z.negate(),
      age,
      seed,
      pigment,
      cast.host.state.time,
      map,
      sampler(map),
    ),
  )
  channels.depthTest = false
  const hold = bed.subarray(0, count),
    blast = bed.subarray(count)
  const ratio = b.swirlRight.length() / a.swirlRight.length()
  const cuts =
    bed.length === 2 * span
      ? [
          bed.subarray(0, count),
          bed.subarray(count, 2 * count),
          bed.subarray(2 * count, count + span),
          bed.subarray(count + span),
        ]
      : [initialCut(Math.sqrt(count)), hold, remap(hold, Math.sqrt(blast.length), ratio), blast]
  const exposedWater = uniform(0)
  const marks = cuts.map((h, i) => cast.mesh(patch(stages[i >> 1], h), channels, -160))
  cast.layers.push(({ t }) => {
    const burst = t - ph.blast
    const sample = cast.at(t)
    const index = burst < 0 ? 0 : 1
    const m = sample.marks.swirlPatch?.x === stages[index].swirlPatch.x ? sample.marks : stages[index]
    const final = m.swirlPatch.equals(stages[index].swirlPatch)
    const show = t >= ph.open && burst < stages[1].swirlTime.y
    exposedWater.value = show && !final && !index ? 1 : 0
    soil.visible = show
    for (let i = 0; i < marks.length; i++) marks[i].visible = show && i === index * 2 + Number(final)
    if (!show) return
    // ImpactCrust first opens the smaller swirl, then replaces the bed
    // when the terrain peel is recorded. Leave the wet apron exposed until then.
    const radius = !index && !final ? m.swirlRight.length() : scale * lerp(13.96, 20, smooth(0, 0.23, burst))
    soil.scale.setScalar(2 * radius)
    const elapsed =
      m === sample.marks
        ? m.swirlTime.x + (t + cast.offset - sample.t)
        : t - (index ? ph.blast : ph.open) + 1 / 60
    age.value.set(elapsed, m.swirlInfo.z, m.swirlTime.y, index)
    seed.value = m.swirlTime.z
    const tint = m.swirlEnergy
    pigment.value.set(tint.x * scarGlow, tint.y * scarGlow, tint.z * scarGlow, m.swirlScale.x)
  })
  return exposedWater
}
