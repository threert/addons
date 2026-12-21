import * as T from 'three/webgpu'
import { positionView, sampler, uv } from 'three/tsl'
import { type Cast, clamp, code, dotNet, lerp, smooth, TAU, v3 } from '../../shared/cosmic/common.ts'
import { Quads, info, tint } from '../../shared/cosmic/quads.ts'

const ashes = code(`
fn starfallWake(p:vec2f,param:vec4f,extra:vec4f,depth:f32,
  grain:texture_3d<f32>,sg:sampler,jet:texture_2d<f32>,sj:sampler)->vec4f{
  let kind=param.x;
  let t=param.y;
  let fade=param.z*saturate(depth*select(3.1,.53,kind<.5));
  let s=param.w;
  let k=extra.x;
  let shape=saturate(1.-dot(p,p));
  var c:vec3f;var alpha=0.;
  if(kind<.5){
    let q=vec3f(p*.105,s+.19*t);
    let g=textureSampleLevel(grain,sg,q,0.);
    let h=textureSampleLevel(grain,sg,q*2.64+g.ggr*.14+t*.043,0.);
    let n=.64*g.r+.36*h.g;
    let mass=smoothstep(.03,.82,shape+1.29*(n-.53))*smoothstep(0.,.36,shape);
    let warm=exp(-4.17*t)*(.69+.52*n);
    let sil=smoothstep(.39,.88,1.-shape)*smoothstep(.32,.88,g.g);
    alpha=mass*(.32+.19*k)*mix(1.,.55,smoothstep(.41,1.19,t));
    let vapor=mix(vec3f(.009,.014,.026),vec3f(.092,.134,.191),n*n);
    c=alpha*(vapor+vec3f(.047,.081,.143)*sil+vec3f(.14,.31,.62)*warm*(.38+h.g)*(.36+shape));
  }else if(kind<1.5){
    let g=textureSampleLevel(jet,sj,p.yx*.083+vec2f(s-t*.46,k),1.);
    let ember=smoothstep(.39,.87,g.r*.45+g.g*.55)*shape*shape;
    alpha=.77*shape*smoothstep(.23,.76,g.r);
    c=alpha*vec3f(.005,.013,.031)+ember*mix(vec3f(.19,.58,1.52),vec3f(1.96,.49,.065),step(.83,k));
  }else if(kind<2.5){
    let hot=mix(vec3f(1.93,3.44,5.17),vec3f(6.07,2.13,.27),step(.74,k));
    c=hot*shape*shape*(.49+1.61*extra.y)*(.33+.67*saturate(1.-abs(p.x)*2.));
  }else{
    let g=textureSampleLevel(jet,sj,p.yx*vec2f(.13,.123)+vec2f(s-t*.43,k),1.);
    let flame=smoothstep(.14,.86,shape*.68+.84*g.r+.37*g.g-.44-.18*p.y)*shape;
    c=flame*mix(vec3f(.025,.306,.86),vec3f(1.19,.295,.018),step(.78,k))*(.34+g.g);
    c+=vec3f(.39,.64,.89)*pow(flame,3.);alpha=.12*flame;
  }
  return vec4f(c,alpha)*fade;
}
`)
const chips = code(`
fn starfallSpall(p:vec2f,info:vec4f,col:vec4f)->vec4f{
  let chip=info.x;
  let edge=abs(p.x+.17*p.y)+abs(p.y)*.58+chip*(.21*sin(p.y*6.7+p.x*3.2)+.25*p.y);
  let alpha=1.-smoothstep(.69,.95,edge);
  let rock=col.rgb+vec3f(.19,.76,1.54)*smoothstep(.43,.86,edge)*saturate(p.x+.4)*col.a;
  let energy=saturate(1.-abs(p.x))*(1.-p.y*p.y);
  return vec4f(mix(col.rgb*energy,rock*alpha,chip),alpha*chip*col.a);
}
`)

const fract = (x: number) => x - Math.floor(x)
const arc = (t: number) => (0.77 + 0.23 * t) * t
const rand = dotNet(4249),
  randSpray = dotNet(9307)
const wake = Array.from({ length: 852 }, (_, i) => {
  const x = rand(),
    y = rand(),
    z = rand()
  const kind = i < 62 ? 0 : i < 169 ? 1 : 2
  const cycle = kind === 0 ? 1 - (i + z) / 62 : kind === 1 ? (i - 62 + z) / 107 : (i - 169 + z) / 683
  return { x, y, z, kind, cycle }
})
const spray = Array.from({ length: 356 }, () => ({ x: randSpray(), y: randSpray(), z: randSpray() }))

export function debris(
  cast: Cast,
  grain: ReturnType<typeof import('three/tsl').texture3D>,
  jet: ReturnType<typeof import('three/tsl').texture<'vec4'>>,
) {
  const p = uv().mul(2).sub(1)
  const ejectaSpeed = cast.host.params.ejectaSpeed ?? 1
  const mist = cast.material(
    'Starfall | smoke, spall and vents',
    ashes(p, info, tint, cast.eye.add(positionView.z), grain, sampler(grain), jet, sampler(jet)),
  )
  const plumes = new Quads(cast, 15500, mist, 43)
  const shards = new Quads(cast, 5600, cast.material('Starfall | spray', chips(p, info, tint)), 198)
  const pos = v3(),
    dir = v3(),
    out = v3(),
    drift = v3(),
    speed = v3()

  // Use the same chronological detachment points as StarfallWake. A contact
  // freezes the end of the firing arc while older parcels keep their velocity.
  function trail(
    base: T.Vector3,
    axis: T.Vector3,
    q: T.Quaternion,
    r: number,
    age: number,
    duration: number,
    seed: number,
    since: number,
  ) {
    const end = clamp(age / duration)
    for (const h of wake) {
      const { kind, cycle } = h
      const a = h.x * TAU + seed * 13.76
      let k = fract(h.y * 23.28 + seed)
      const dt = age + since - cycle * duration
      const life = kind === 0 ? 1.05 + 0.49 * h.y : kind === 1 ? 0.27 + 0.19 * h.z : 0.133 + 0.42 * h.y
      const u = clamp(dt / life)
      const gap = (arc(end) - arc(cycle)) * (48 / r + 8)
      const z = gap - (kind === 0 ? 1.05 : kind === 1 ? 5.5 : 9.3) * u * (1 - 0.54 * u)
      const offset = kind === 0 ? 0.21 + u * 0.46 : 0.87 + (0.75 + 1.76 * h.z) * u
      let fade = cycle > end ? 0 : smooth(0, 0.034, dt) * (1 - smooth(0.35, 1, u)) * smooth(0.01, 0.14, cycle)
      if (fade <= 0.0001 && !(kind === 2 && (h.y < 0.19 || (h.y > 0.52 && dt < 1.02 && cycle < end))))
        continue
      out.set(-Math.cos(a), Math.sin(a), 0).applyQuaternion(q)
      drift.set(0.36 * u, u * u * (kind === 0 ? 1.73 : -0.82), -0.54 * u)
      pos
        .copy(base)
        .addScaledVector(axis, r * z)
        .addScaledVector(out, r * offset * (0.41 + 0.87 * k))
        .addScaledVector(drift, r)
      dir.copy(axis).addScaledVector(out, -0.027 - 0.21 * h.z)
      dir.y += u * 0.12
      let w: number, len: number
      if (kind === 0) {
        const pocket = 0.5 + 0.5 * Math.sin(74 * cycle + seed + 1.63 * Math.sin(cycle * 31 + seed * 4.1))
        const growth = smooth(0.015, 0.55, u)
        pos.addScaledVector(out, r * (0.08 + 0.62 * growth) * (0.25 + 0.75 * h.z))
        fade *= smooth(1.88, 6.05, gap) * (0.58 + 0.58 * pocket)
        w = (0.58 + 0.48 * h.z + 0.34 * pocket + 1.12 * growth) * (0.87 + 0.21 * k)
        len = w * (1.14 + 0.34 * k)
      } else if (kind === 1) {
        w = 0.044 + 0.107 * h.y
        len = 0.174 + 0.47 * k
        fade *= smooth(0.01, 0.09, dt)
      } else if (h.y > 0.52) {
        const l = clamp(dt / (0.48 + 0.54 * k)),
          behind = gap - 1.93 * l * (1 - 0.51 * l)
        const radius = (0.23 + 0.76 * h.z) * (0.61 + 1.12 * l)
        drift.set(0.22 * l, l * (0.58 - 0.86 * h.z), -0.13 * l)
        pos
          .copy(base)
          .addScaledVector(axis, r * behind)
          .addScaledVector(out, r * radius)
          .addScaledVector(drift, r)
        dir.copy(axis).addScaledVector(out, -0.08)
        fade =
          cycle > end ? 0 : smooth(0.025, 0.14, cycle) * smooth(2.9, 6.66, gap) * (1 - smooth(0.39, 1, l))
        fade *= 0.66 + 0.34 * Math.sin(25 * dt + seed + 37 * h.z)
        w = (0.014 + 0.026 * k) * (0.8 + 0.48 * h.z)
        len = w * (1.19 + 1.37 * h.z)
        k = fract(k + 0.18)
      } else if (h.y < 0.19) {
        const t = fract(cycle + age * (5.6 + 1.2 * k)),
          spread = 0.22 + 0.39 * k + t * (0.84 + 1.49 * h.z)
        const depth = -1.53 + 0.24 * k + t * (t * 1.14 - 0.74 * h.z)
        pos
          .copy(base)
          .addScaledVector(axis, r * depth)
          .addScaledVector(out, r * spread)
        dir.copy(out).addScaledVector(axis, 1.89 * t - 0.64 * h.z)
        w = 0.008 + 0.013 * h.z
        len = 0.014 + 0.105 * k * k
        fade =
          smooth(0.045, 0.24, age) *
          smooth(0, 0.16, t) *
          (1 - smooth(0.35, 0.99, t)) *
          (1 - smooth(0, 0.074, since))
        k *= 0.71
      } else {
        w = 0.008 + 0.018 * h.z * h.z
        len = (0.022 + 0.23 * k ** 6) * (1 - 0.44 * u)
      }
      if (fade > 0.0001) plumes.put(pos, dir, w * r, len * r, 0, kind, dt, fade, h.x + seed, k, h.z, 0, 0)
    }
  }
  function bed(base: T.Vector3, r: number, t: number, seed: number) {
    for (const h of wake) {
      const k = fract(h.y * 23.28 + seed)
      if (h.kind > 0 && k < 0.82) continue
      const a = h.x * TAU + seed * 13.76
      const u = fract(h.cycle + t * (1.37 + 1.27 * k))
      const pocket = clamp(0.48 + 0.42 * Math.sin(3 * a + seed) + 0.24 * Math.sin(7 * a + 1.8 * seed))
      const gap = 0.24 + 0.96 * h.z + 0.12 * u
      const y = 0.055 + 0.088 * gap + u * (0.12 + 0.51 * h.y) * (0.39 + 0.83 * pocket)
      out.set(Math.cos(a), 0, -Math.sin(a))
      pos.copy(base).addScaledVector(out, r * gap)
      pos.y += r * y + 0.06
      dir.set(0.17 * Math.sin(a * 3 + t * 3), 1, 0).addScaledVector(out, 0.38 * k - 0.12)
      let fade =
        smooth(0, 0.1, u) * (1 - smooth(0.51, 1, u)) * smooth(0, 0.19, t) * (1 - smooth(0.76, 1.72, t))
      let w: number, len: number, kind: number
      if (h.kind === 0) {
        w = 0.17 + 0.23 * k
        len = 0.25 + 0.48 * h.y * (0.26 + pocket)
        kind = 3
        fade *= 0.26 + 0.72 * pocket
      } else {
        w = 0.004 + 0.007 * k
        len = 0.009 + 0.043 * h.y
        pos.y += u * r * (0.36 + h.z)
        kind = 2
      }
      if (fade > 0.0001) plumes.put(pos, dir, r * w, r * len, 0, kind, u, fade, h.x + seed, k, h.z, 0, 0)
    }
  }
  function burst(base: T.Vector3, r: number, t: number, seed: number, ground: boolean, last: boolean) {
    const kick = ground ? (last ? 1 : 0.65) : 0
    for (const h of spray) {
      const a = TAU * h.x + seed * 5
      const chip = fract(673.38 * h.y + 184.1 * h.z) >= 0.864
      const life = lerp(0.17, 0.74, h.z) + (chip ? 0.45 : 0)
      const age = t - 0.056 * h.z
      if (age < 0 || age >= life) continue
      const x = age / life
      out.set(Math.cos(a), 0.22 + 1.54 * h.y * h.y, -Math.sin(a)).normalize()
      speed.copy(out).multiplyScalar((3.8 + 9.3 * fract(133.7 * h.x)) * (chip ? 0.68 : 1) * ejectaSpeed)
      speed.x *= 1 + 0.29 * kick
      speed.y *= 1 + 0.47 * kick
      speed.z *= 1 + 0.29 * kick
      pos
        .copy(out)
        .multiplyScalar(0.28 + 0.67 * h.z)
        .addScaledVector(speed, age * (1 - 0.3 * x))
      pos.y -= 5.8 * age * age
      const fade = (1 - smooth(0.38, 1, x)) * smooth(-0.12, 0.1, pos.y) * (last ? 1 : 0.68)
      if (fade < 0.0001) continue
      pos.multiplyScalar(r).add(base)
      dir.copy(speed).multiplyScalar(1 - 0.6 * x)
      dir.y -= 11.6 * age
      const w = chip ? 0.015 + 0.06 * h.z : 0.003 + 0.012 * h.z
      const len = chip ? w * 1.66 : 0.046 + 0.346 * h.y ** 4 * (1 - x)
      const light = fract(h.z * 21),
        amber = fract(h.x * 27.54) >= 0.81
      const rr = chip ? 0.009 : amber ? 3.4 : lerp(0.12, 1.84, light)
      const gg = chip ? 0.023 : amber ? 1.08 : lerp(0.86, 3.28, light)
      const bb = chip ? 0.054 : amber ? 0.15 : lerp(2.43, 4.76, light)
      shards.put(
        pos,
        dir,
        w * r * (1 + kick * (chip ? 0.85 : 0.45)),
        len * r * (1 + kick * (chip ? 0.65 : 0.84)),
        chip ? a + age * 13.8 : 0,
        +chip,
        0,
        0,
        0,
        rr * fade,
        gg * fade,
        bb * fade,
        fade,
      )
    }
  }
  return {
    trail,
    bed,
    burst,
    flush() {
      plumes.flush()
      shards.flush()
    },
  }
}
