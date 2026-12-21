import * as T from 'three/webgpu'
import { attribute, texture, vec4, wgslFn } from 'three/tsl'
import type { Host, Frame } from '../../stage/cast.ts'
import { V3, Stream, surface, ease, map, radians, sat, lerp } from './stream.ts'
import type { V } from './stream.ts'

const brush = wgslFn(/* wgsl */ `
fn swordBurst(tc:vec4f,light:vec4f,a:vec4f,b:vec4f,cloud:f32)->vec4f{
  let kind=tc.z;
  let pink=tc.w;
  let rose=vec3f(1.,.72,.96);
  let violet=vec3f(.44,.38,1.);
  let magenta=vec3f(.74,.24,1.);
  let hot=vec3f(.92,.94,1.);
  var rgb=vec3f(0.);
  var alpha=0.;
  var coverage=0.;
  if(kind<.5){
    rgb=mix(rose,vec3f(1.),smoothstep(.55,.85,a.x))*7.;
    alpha=saturate(4.*a.x);
  }else if(kind<1.5){
    rgb=mix(magenta,rose,smoothstep(.45,.95,a.y))*3.6;
    alpha=saturate(a.y*3.);
  }else if(kind<2.5){
    rgb=mix(violet,mix(hot,magenta,step(.5,pink)),saturate(pink+.5))*1.2;
    alpha=a.z;
  }else if(kind<3.5){
    rgb=mix(mix(violet,vec3f(1.,.46,.95),pink),vec3f(1.),smoothstep(.2,.8,a.w))*5.;
    alpha=a.w;
  }else if(kind<4.5){
    let k=step(.5,light.r);
    let edge=cloud-tc.w;
    let dissolve=smoothstep(-.10,.05,edge);
    let band=smoothstep(-.11,.04,edge)*(1.-smoothstep(.03,.17,edge));
    rgb=mix(mix(violet,magenta,k),mix(hot,rose,k),smoothstep(.1,.75,b.x))*3.;
    rgb+=mix(hot,vec3f(1.,.46,.95),k)*4.5*band;
    alpha=b.x*dissolve;
    return vec4f(rgb*alpha*light.w,0.);
  }else if(kind<5.5){
    rgb=mix(mix(violet,magenta,pink),mix(hot,rose,pink),smoothstep(.55,.9+.05*pink,b.y))*(3.4-.8*pink);
    alpha=saturate(b.y*4.);
  }else if(kind<6.5){
    rgb=mix(vec3f(.05,.05,.12),vec3f(.30,.30,.46),smoothstep(0.,1.,b.z));
    alpha=saturate(b.z*1.3)*smoothstep(-.15,.1,cloud-tc.w);
    coverage=alpha;
  }else{
    rgb=mix(vec3f(.45,.1,.95),vec3f(1.,.66,1.),smoothstep(.25,.9,b.w))*2.;
    alpha=saturate(b.w*1.8);
  }
  return vec4f(rgb*light.rgb*alpha,coverage)*light.w;
}
`)

const hold = (t: number) => sat(4 * (1 - t))
const blink = (t: number) => sat(2 * (1 - t))
function scale(u: number, start: number, t: number, mid: number, end: number) {
  if (u < t) return lerp(start, mid, 1 - (1 - u / t) ** 1.55)
  return lerp(mid, end, 1 - (1 - sat((u - t) / (1 - t))) ** 2)
}
function rand(k: number, i: number) {
  let x = (Math.imul(k + 17831, 2654435761) ^ Math.imul(i + 413, 1597334677)) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

export async function form(h: Host) {
  const petalSize = h.params.petalSize ?? 1
  const sparkSize = h.params.sparkSize ?? 1
  const names = [
    'SwordStar',
    'SwordRing',
    'Glow',
    'Spark',
    'ShockRing',
    'SwordPetal',
    'Smoke',
    'SwordButterfly',
    'NoiseCloud',
  ]
  const tex = await Promise.all(names.map(name => map(name + '.png', false)))
  tex[8].wrapS = tex[8].wrapT = T.RepeatWrapping
  const uv = attribute('sUV', 'vec4'),
    lit = attribute('sLit', 'vec4')
  const sample = (index: number) => texture(tex[index], uv.xy).r
  const color = brush(
    uv,
    lit,
    vec4(sample(0), sample(1), sample(2), sample(3)),
    vec4(sample(4), sample(5), sample(6), sample(7)),
    texture(tex[8], uv.xy.mul(2)).r,
  )
  const mat = surface('Sword | Cast')
  mat.fragmentNode = color
  const starMat = surface('Sword | Guard star')
  starMat.fragmentNode = color
  starMat.depthTest = false
  const stream = new Stream(mat, 116, 768)
  const tops = new Stream(starMat, 204, 8)
  h.root.add(stream.mesh, tops.mesh)
  const land = h.samples.find(s => s.marks.clock.z > 0)
  const shineIndex = h.samples.findIndex(s => s.marks.ult.y === 3)
  const shine = h.samples[shineIndex]
  const rise = h.samples.find(s => s.marks.ult.y === 7)
  const exitIndex = h.samples.findIndex(s => s.marks.form.x === 6)
  const exit = h.samples[exitIndex]
  const sheath = h.samples[exitIndex - 1]?.marks
  const off = sheath?.katana.clone().addScaledVector(sheath.katanaF, 0.35)
  const right = new V3(),
    up = new V3(),
    view = new V3(),
    x = new V3(),
    y = new V3()
  const p = new V3(),
    v = new V3(),
    q = new V3(),
    dir = new V3(),
    z = new V3()
  const origin = h.samples[0].bones.RightHand
  const wings = h.at(0.05).bones.RightHand
  const lateral = h.samples[0].forward.clone().cross(T.Object3D.DEFAULT_UP).normalize()
  const splash = land?.marks.ground.clone().add(new V3(0, 0.03, 0))
  const riseDirection =
    rise?.marks.lunar.clone().sub(rise.marks.ground).setY(0).normalize() ?? new V3(0, 0, -1)
  const field = rise?.marks.chest.clone().add(new V3(0, -1.2, 0))
  const starAt = shine && h.samples[shineIndex - 1].marks.katana
  let sceneTime = 0

  function quad(
    o: V,
    hx: V,
    hy: V,
    kind: number,
    k: number,
    alpha: number,
    r = 1,
    g = 1,
    b = 1,
    flip = 0,
    spread = 1,
  ) {
    if (alpha <= 0.00001) return
    const batch = kind === 0 ? tops : stream
    const first = batch.count
    const width = kind === 5 || kind === 6 ? 0.5 : 1
    for (let i = 0; i < 4; i++) {
      const sx = i & 1,
        sy = i >> 1
      q.copy(o)
        .addScaledVector(hx, sx * 2 - 1)
        .addScaledVector(hy, sy * 2 - 1)
      const u = (sx + (flip & 1)) * width
      const v = kind === 6 ? (sy + (flip >> 1)) * 0.5 : sy
      const shade = 1 + (sx * 2 - 1) * (spread - 1)
      batch.add(q, u, v, kind, k, r * shade, g * shade, b * shade, alpha)
    }
    batch.grid(first, 1, 1)
  }
  function sprite(
    o: V,
    size: number,
    angle: number,
    kind: number,
    k: number,
    alpha: number,
    r = 1,
    g = 1,
    b = 1,
    flip = 0,
    fold = 1,
    shade = 1,
  ) {
    if (alpha <= 0.00001 || size < 0.001) return
    if (kind === 0) size *= sparkSize
    const c = 0.5 * size * Math.cos(angle),
      s = 0.5 * size * Math.sin(angle)
    x.copy(right).multiplyScalar(c).addScaledVector(up, -s).multiplyScalar(fold)
    y.copy(up).multiplyScalar(c).addScaledVector(right, s)
    quad(o, x, y, kind, k, alpha, r, g, b, flip, shade)
  }
  function jets(o: V, age: number, burst: number) {
    const end = burst === 2,
      star = burst === 1
    const n = end ? 36 : star ? 20 : 26
    const k = star ? 0.64 : 1
    const drag = end ? 2 : 3
    const damping = Math.exp(-age * drag)
    for (let i = 0; i < n; i++) {
      const key = burst * 61 + i
      const t = age / lerp(end ? 0.3 : 0.2, end ? 0.7 : star ? 0.4 : 0.45, rand(key, 0))
      if (t > 1) continue
      const a = rand(key, 1) * 2 * Math.PI,
        u = rand(key, 2) * 2 - 1,
        l = Math.sqrt(1 - u * u)
      dir.set(l * Math.cos(a), u, l * Math.sin(a))
      const velocity = k * lerp(end ? 0.5 : star ? 3 : 2, end ? 3 : star ? 9 : 7, rand(key, 3))
      p.copy(o)
      if (end) p.addScaledVector(sheath.katanaF, 0.9 * (rand(key, 4) - 0.5))
      else p.addScaledVector(dir, 0.1 * k * rand(key, 4))
      p.addScaledVector(dir, (velocity * (1 - damping)) / drag)
      if (end) p.y += 0.736 * age * age
      const width = k * lerp(0.02, 0.05, rand(key, 5)) * sparkSize
      const length = width * (end ? 3 : 4) + velocity * damping * (end ? 0.05 : 0.06) * sparkSize
      x.copy(dir)
        .projectOnPlane(view)
        .normalize()
        .multiplyScalar(0.5 * length)
      y.crossVectors(view, x)
        .normalize()
        .multiplyScalar(0.5 * width)
      quad(p, x, y, 3, star ? 1 : 0, (end ? 1 : 0.63) * blink(t))
    }
  }
  function butterflies(o: V, age: number, count: number, exit: boolean) {
    for (let i = 0; i < count; i++) {
      const key = i + (exit ? 277 : 246)
      const t = age / lerp(exit ? 0.9 : 0.8, exit ? 1.4 : 1.2, rand(key, 0))
      if (t >= 1) continue
      const a = rand(key, 1) * 2 * Math.PI,
        u = rand(key, 2) * 2 - 1,
        l = Math.sqrt(1 - u * u)
      const speed = lerp(exit ? 0.5 : 0.6, exit ? 1.5 : 1.6, rand(key, 3))
      dir.set(l * Math.cos(a), u, l * Math.sin(a))
      if (!exit && i !== 0) dir.addScaledVector(lateral, -2 * dir.dot(lateral))
      p.copy(o).addScaledVector(dir, speed * age + (exit ? 0.3 : 0.25) * rand(key, 4))
      p.y += age * lerp(exit ? 0.8 : 0.4, exit ? 1.8 : 1.1, rand(key, 5))
      p.addScaledVector(lateral, 0.093 * Math.sin(11 * age + a))
      if (!exit) p.y += age * [0, 0.09, 0.45, 0.15, 0.34][i]
      p.y += 0.064 * Math.sin(10 * age - a)
      const rnd = rand(key, 8)
      const phase = sceneTime * 2 * Math.PI * 7 * (0.75 + 0.5 * rnd) + rnd * 37
      const open = ease(0.5 + 0.5 * Math.sin(phase))
      const size = lerp(exit ? 0.14 : 0.16, exit ? 0.26 : 0.3, rand(key, 6))
      const alpha = hold(t) * sat(t / 0.08) * (exit ? 1 : 0.72)
      const gain = (0.55 + 0.45 * open) * (exit ? 1 : 1.48)
      sprite(
        p,
        size,
        (-35 + 70 * rand(key, 7)) * radians,
        7,
        0,
        alpha,
        gain * lerp(0.75, 0.9, rnd),
        gain * lerp(0.8, 0.7, rnd),
        gain,
        0,
        0.14 + 0.86 * open,
        1 + 0.18 * Math.cos(phase),
      )
    }
  }
  function leaves(o: V, age: number, kind: number) {
    const end = kind === 2,
      moon = kind === 1
    const n = moon ? 40 : end ? 14 : 10
    for (let i = 0; i < n; i++) {
      const key = i + 345 + kind * 97
      const life = lerp(moon ? 0.8 : end ? 0.5 : 0.4, moon ? 1.5 : end ? 1 : 0.8, rand(key, 0))
      const t = age / life
      if (t >= 1) continue
      const a = rand(key, 1) * Math.PI * 2
      p.copy(o)
      if (moon) {
        const arc = a + age * 1.37
        const radius = 1.5 * (1 - 0.2 * rand(key, 2)) + age * lerp(0.2, 1, rand(key, 3))
        dir.copy(riseDirection)
        z.crossVectors(dir, T.Object3D.DEFAULT_UP).normalize()
        p.addScaledVector(z, radius * Math.cos(arc)).addScaledVector(dir, age * (rand(key, 4) - 0.5) * 0.73)
        p.y += radius * Math.sin(arc) + 0.075 * Math.cos(age * 5 + a)
      } else {
        const u = end ? 2 * rand(key, 2) - 1 : Math.cos(50 * radians * rand(key, 2))
        const l = Math.sqrt(1 - u * u)
        dir.set(l * Math.cos(a), u, l * Math.sin(a))
        if (end) p.addScaledVector(sheath.katanaF, 0.9 * (rand(key, 4) - 0.5))
        else p.addScaledVector(z.set(Math.cos(a), 0, Math.sin(a)), 0.5 * rand(key, 4))
        p.addScaledVector(dir, age * lerp(end ? 0.5 : 1.5, end ? 2.5 : 4, rand(key, 3)))
        p.y += age * age * (end ? 0.49 : -1.962)
      }
      const size = lerp(moon ? 0.05 : end ? 0.05 : 0.06, moon ? 0.13 : end ? 0.12 : 0.14, rand(key, 5))
      const angle = rand(key, 6) * 6.28318 + lerp(-420, 420, rand(key, 7)) * radians * age
      sprite(
        p,
        size * petalSize,
        angle,
        5,
        moon ? 1 : 0,
        sat(t / 0.06) * sat((1 - t) / 0.3) * (moon ? 0.72 : end ? 1 : 0.63),
        1,
        1,
        1,
        t > 0.5 ? 1 : 0,
      )
    }
  }
  function shock(o: V, t: number, moon: boolean) {
    if (t >= 1) return
    const radius = (moon ? 7 : 3.2) * scale(t, moon ? 0.12 : 0.15, 0.35, moon ? 0.75 : 0.8, 1)
    const k = t < 0.4 ? t * 0.08 : 0.032 + (t - 0.4) * 1.36
    if (moon) {
      dir.copy(riseDirection)
      x.crossVectors(dir, T.Object3D.DEFAULT_UP).multiplyScalar(radius)
      y.copy(dir).multiplyScalar(radius)
    } else {
      x.set(radius, 0, 0)
      y.set(0, 0, -radius)
    }
    quad(o, x, y, 4, k, hold(t) * (moon ? 0.17 : 0.35), moon ? 1 : 0)
  }
  function dust(o: V, age: number) {
    for (let i = 0; i < 10; i++) {
      const key = i + 883,
        t = age / lerp(0.6, 1, rand(key, 0))
      if (t >= 1) continue
      const a = rand(key, 1) * Math.PI * 2
      p.copy(o).addScaledVector(
        v.set(Math.cos(a), 0, Math.sin(a)),
        0.4 * (1 - 0.3 * rand(key, 2)) + (lerp(1.2, 3, rand(key, 3)) * (1 - Math.exp(-3 * age))) / 3,
      )
      const size = lerp(0.6, 1.1, rand(key, 4)) * (0.5 + t)
      sprite(
        p,
        size,
        rand(key, 5) * 6.2832,
        6,
        t,
        sat(t / 0.15) * sat((1 - t) / 0.85) * 0.24,
        1,
        1,
        1,
        Math.floor(4 * t),
      )
    }
  }
  function draw(f: Frame) {
    right.set(1, 0, 0).applyQuaternion(f.camera.quaternion)
    up.set(0, 1, 0).applyQuaternion(f.camera.quaternion)
    view.set(0, 0, -1).applyQuaternion(f.camera.quaternion)
    sceneTime = f.marks.game.x
    const time = f.t + 1 / 60
    if (time < 1.25) {
      const hand = f.bones.RightHand,
        t = time / 0.28
      const open =
        t < 0.2 ? lerp(0.2, 1, ease(t / 0.2)) : t < 0.45 ? 1.05 : lerp(1.05, 0.1, sat((t - 0.45) / 0.55))
      sprite(hand, 1.6, 0, 2, 0, 0.24 * blink(time / 0.16), 0.55, 0.48, 1.2)
      sprite(hand, 1.5 * open, 23 * radians, 0, 0, 0.24 * hold(t))
      sprite(hand, 1.8 * scale(time / 0.3, 0.1, 0.3, 0.9, 1), 0, 1, 0, 0.35 * hold(time / 0.3), 0.52, 0.54, 1)
      jets(origin, time, 0)
      if (time > 0.05) butterflies(wings, time - 0.05, 5, false)
    }
    if (land && splash && time > land.t && time < land.t + 1) {
      const age = time - land.t
      shock(splash, age / 0.32, false)
      dust(splash, age)
      leaves(splash, age, 0)
    }
    if (shine && time > shine.t && time < shine.t + 0.46) {
      const age = time - shine.t,
        t = age / 0.3
      const k =
        t < 0.18
          ? lerp(0.15, 1, ease(t / 0.18))
          : t < 0.6
            ? lerp(1, 0.8, (t - 0.18) / 0.42)
            : lerp(0.8, 0.05, (t - 0.6) / 0.4)
      sprite(starAt, 1.15 * 0.72 * k, (18 + 60 * age) * radians, 0, 0, 0.24 * hold(t))
      sprite(starAt, 1.2 * 0.64, 0, 2, 0, 0.62 * blink(age / 0.2), 2.4, 2.4, 2.4)
      if (age > 0.04) {
        const u = (age - 0.04) / 0.36
        sprite(starAt, 2.4 * 0.64 * scale(u, 0.08, 0.3, 0.85, 1), 0, 1, 0, 0.075 * hold(u))
      }
      jets(starAt, age, 1)
    }
    if (rise && field && time > rise.t && time < rise.t + 1.52) {
      const age = time - rise.t,
        t = age / 0.8,
        o = rise.marks.chest
      sprite(o, 3.4 * scale(t, 0.12, 0.16, 0.94, 1.04), 0, 1, 0, 0.35 * hold(t))
      if (age > 0.07) {
        const u = (age - 0.081) / 0.55
        sprite(
          o,
          4.5 * scale(u, 0.12, 0.16, 0.94, 1.04),
          0,
          1,
          0,
          0.17 * (u < 0.6 ? 0.6 - (0.1 * u) / 0.6 : sat((1 - u) / 0.4) * 0.5),
        )
      }
      sprite(o, 3, 0, 2, 1, 0.24 * blink(age / 0.2))
      shock(field, age / 0.5, true)
      leaves(o, age, 1)
    }
    if (off && time > exit.t && time < exit.t + 1.4) {
      const age = time - exit.t
      sprite(off, 1.4, 0, 2, 0, blink(age / 0.2), 0.55, 0.48, 1.2)
      jets(off, age, 2)
      leaves(off, age, 2)
      butterflies(off, age, 6, true)
    }
    stream.flush()
    tops.flush()
  }
  function dispose() {
    for (const t of tex) t.dispose()
    stream.dispose()
    tops.dispose()
  }
  return { draw, dispose }
}
