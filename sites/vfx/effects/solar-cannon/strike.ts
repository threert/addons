import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { layer } from './mesh.ts'
import { dust, type spall } from './spall.ts'
import { fraction, saturate, up, V } from './state.ts'
import type { Frame, Host } from '../../stage/cast.ts'
import type { Textures } from './textures.ts'
import type { Trace } from './optics.ts'

// StrikeFront and the five layers still enabled on FX_Qigong_Hit by SolarArt.
// All instances share a premultiplied pass. The smoke covers the background
// and the emissive layers contribute radiance with zero opacity.
const fragment = /* wgsl */ `
fn impactFrag(at:vec4f,tint:vec4f,time:f32,gap:f32,eyeZ:f32,
    smoke:texture_2d<f32>,cloud:texture_2d<f32>,cell:texture_2d<f32>,
    soft:texture_2d<f32>,glow:texture_2d<f32>,spark:texture_2d<f32>,rep:sampler) -> vec4f {
    let p=at.xy;
    let k=at.z;
    let uv=p*.5+vec2f(.5);
    let dx=dpdx(uv);
    let dy=dpdy(uv);
    let hot=vec3f(1.,.95,.82);
    let amber=vec3f(1.,.56,.12);
    if(k<.5){
        let r=dot(p,p);
        return vec4f(tint.rgb*(exp2(-r*9.)+exp2(-r*69.)*3.4)*saturate(1.-r),0.);
    }
    if(k<1.5){
        return vec4f(tint.rgb*exp2(-p.y*p.y*9.)*saturate(1.-p.x*p.x),0.);
    }
    if(k<2.5){
        let q=(uv+vec2f(fract(at.w*.5)*2.,1.-floor(at.w*.5)))*.5;
        let v=textureSampleGrad(smoke,rep,q,dx*.5,dy*.5).r;
        let c=mix(vec3f(.10,.05,.04),vec3f(.16,.11,.09),smoothstep(0.,1.,v));
        let d=textureSampleGrad(cloud,rep,q*1.3+vec2f(.05,.1)*time,dx*.65,dy*.65).r;
        let cut=1.25-1.5*tint.w;
        let a=saturate(1.4*v)*smoothstep(cut-.25,cut+.25,d)*saturate(gap/.8);
        return vec4f(c*a,a);
    }
    if(k<3.5){
        let v=pow(textureSampleGrad(cloud,rep,uv*.7-vec2f(0.,time*.6),dx*.7,dy*.7).r,1.6);
        let mask=textureSampleGrad(soft,rep,uv,dx,dy).r;
        let d=textureSampleGrad(cell,rep,uv*1.2-vec2f(0.,time*.4),dx*1.2,dy*1.2).r;
        let cut=1.12-1.24*tint.a;
        let keep=smoothstep(cut-.12,cut+.12,d);
        let band=keep*(1.-smoothstep(cut+.12,cut+.22,d));
        let c=mix(vec3f(1.,.30,.05),hot,smoothstep(.3,.9,v))*tint.rgb+amber*(2.*band);
        return vec4f(c*3.2*saturate(1.8*v)*mask*keep,0.);
    }
    if(k<4.5){
        let v=textureSampleGrad(spark,rep,uv,dx,dy).r;
        return vec4f(mix(amber,hot,smoothstep(.2,.8,v))*5.*tint.rgb*(tint.w*v),0.);
    }
    if(k>6.5){
        if(k<7.5){ return quarryDust(p,at.w,tint.r,gap,eyeZ)*tint.w; }
        if(k<8.5){
            let q=(uv+vec2f(fract(at.w*.5)*2.,1.-floor(at.w*.5)))*.5;
            let v=textureSampleGrad(smoke,rep,q,dx*.5,dy*.5).r;
            let c=mix(vec3f(.05,.055,.065),vec3f(.22,.24,.27),smoothstep(0.,1.,v));
            let d=textureSampleGrad(cloud,rep,q*1.2+vec2f(.04,.08)*time,dx*.6,dy*.6).r;
            let cut=1.3-1.6*tint.w;
            let a=saturate(1.2*v)*smoothstep(cut-.3,cut+.3,d)*saturate(gap/1.2);
            return vec4f(c*a,a);
        }
        let s=textureSampleGrad(spark,rep,uv,dx,dy).r;
        let d=textureSampleGrad(soft,rep,uv,dx,dy).r;
        let v=select(s,d,k<9.5);
        let c=mix(vec3f(.46,.75,1.),vec3f(.86,.96,1.),smoothstep(.2,.8,v));
        let dye=select(c,vec3f(1.,.664,.384),tint.r>.5);
        return vec4f(dye*select(2.9,1.34,k<9.5)*(tint.a*v),0.);
    }
    let v=textureSampleGrad(glow,rep,uv,dx,dy).r;
    return vec4f(select(.96*amber,3.*hot,k>5.5)*tint.rgb*(v*tint.w),0.);
}
`

function hash(seed: number) {
  let n = (Math.imul(seed, 747796405) + 2891336453) >>> 0
  n = Math.imul(n ^ (n >>> 16), 2246822519)
  return (n & 65535) / 65536
}

interface Impact {
  position: T.Vector3
  birth: number
  seed: number
}
interface Wave {
  position: T.Vector3
  axis: T.Vector3
  age: number
  since: number
  radius: number
  seed: number
}

// Preserve every re-touch and the world-space path of moving stone anchors.
function impacts(h: Host) {
  const hits: Impact[] = []
  const frames = new WeakMap<Frame['marks'], Wave[]>()
  for (const { marks: m, t } of h.samples) {
    const waves: Wave[] = []
    for (const k of Object.keys(m)) {
      if (k.startsWith('hit')) {
        const age = m['age' + k.slice(3)]?.x
        if (age == null || age > 0.001) continue
        hits.push({ birth: t - age, position: m[k], seed: (hits.length + 1) * 571 })
      }
      if (k.startsWith('strike')) {
        const suffix = k.slice(6),
          wave = m['wave' + suffix]
        if (!wave) continue
        waves.push({
          position: m[k],
          axis: m['dir' + suffix] ?? m.axis,
          age: wave.x,
          since: wave.y,
          radius: wave.z,
          seed: Number(suffix),
        })
      }
    }
    if (waves.length) frames.set(m, waves)
  }
  return { hits, frames }
}

export function strike(
  h: Host,
  tex: Textures,
  depth: T.Node<'float'>,
  trace: Trace,
  quarry: Awaited<ReturnType<typeof spall>>,
) {
  const { hits, frames } = impacts(h)
  const impactSize = h.params.impactSize ?? 1
  const count = 24 * 24 + hits.length * 96 + quarry.capacity
  const g = new T.BufferGeometry()
  const indices: number[] = []
  for (let i = 0; i < count * 4; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
  g.setIndex(indices)
  function data(key: string, size: number) {
    const attr = new T.BufferAttribute(new Float32Array(count * 4 * size), size).setUsage(T.DynamicDrawUsage)
    g.setAttribute(key, attr)
    return attr
  }
  const position = data('position', 3),
    style = data('impactStyle', 4),
    color = data('impactColor', 4)
  const mat = layer('Qigong | pressure fronts and impact plumes')
  const time = K.uniform(0)
  const source = K.texture(tex.Smoke)
  const frag = K.wgslFn<T.Node[]>(fragment, [dust])
  mat.fragmentNode = frag(
    K.attribute('impactStyle', 'vec4'),
    K.attribute('impactColor', 'vec4'),
    time,
    depth.add(K.positionView.z),
    K.positionView.z.negate(),
    source,
    K.texture(tex.NoiseCloud),
    K.texture(tex.NoiseCell),
    K.texture(tex.GlowSoft),
    K.texture(tex.Glow),
    K.texture(tex.Spark),
    K.sampler(source),
  )
  const mesh = new T.Mesh(g, mat)
  mesh.name = 'Solar | backscatter'
  mesh.renderOrder = 3007
  mesh.frustumCulled = false
  mesh.visible = false
  h.root.add(mesh)
  const view = new V(),
    screenX = new V(),
    screenY = new V(),
    look = new V()
  const horiz = new V(),
    vert = new V(),
    o = new V(),
    p = new V(),
    v = new V(),
    x = new V(),
    y = new V()
  const lightColor = new T.Color(1, 0.68, 0.36).convertSRGBToLinear()
  let n = 0

  function quad(
    mid: T.Vector3,
    dx: T.Vector3,
    dy: T.Vector3,
    kind: number,
    r: number,
    g: number,
    b: number,
    a = 1,
    frame = 0,
  ) {
    const i = n
    if (n >= count * 4) return
    for (let j = 0; j < 4; j++) {
      const u = j === 1 || j === 2 ? 1 : -1,
        w = j >= 2 ? 1 : -1
      position.setXYZ(
        i + j,
        mid.x + dx.x * u + dy.x * w,
        mid.y + dx.y * u + dy.y * w,
        mid.z + dx.z * u + dy.z * w,
      )
      style.setXYZW(i + j, u, w, kind, frame)
      color.setXYZW(i + j, r, g, b, a)
    }
    n += 4
  }

  function blast(eye: T.Vector3, w: Wave, dt: number) {
    const { seed, position: point, radius: r } = w
    const age = w.age + dt,
      fade = 1 - saturate((w.since + dt) / 0.42)
    view.subVectors(eye, point)
    const dist = view.length()
    if (age < 0 || fade <= 0 || dist < 0.68 || view.dot(look) > r) return
    view.divideScalar(dist)
    horiz.crossVectors(view, screenY).normalize()
    vert.crossVectors(horiz, view)
    const scale = T.MathUtils.clamp(dist * 0.022, 0.83, 2.8)
    const phase = fraction(age * 5.3)
    const span = (0.23 + phase * (2 - phase)) * Math.max(r * 1.85, scale * 4) * impactSize
    trace(point, point, span, 10.7 * fade, age * 22 + seed, 0.48 + 0.18 * phase)
    const flash = 1 - 0.55 * phase
    const size = Math.max(1.7, scale * 1.7) * (0.51 + 0.49 * flash) * impactSize
    o.copy(point).addScaledVector(view, Math.min(0.23, dist * 0.016))
    let c = flash * fade * 3.7
    quad(
      o,
      x.copy(horiz).multiplyScalar(size),
      y.copy(vert).multiplyScalar(size),
      0,
      c,
      c * 0.8064,
      c * 0.6282,
    )
    c = 7 * flash * fade
    quad(o, x.multiplyScalar(2.42), y.multiplyScalar(0.074), 1, c, c * 0.56, c * 0.155)
    for (let j = 0; j < 22; j++) {
      const id = seed + j * 37,
        a = hash(id),
        b = hash(id + 1),
        q = hash(id + 2)
      const angle = j * 2.4 + b * 0.71
      const u = fraction(age * (2.8 + b) + a)
      const fire = (1.1 + b * 5.3) * (1 - u) * fade * 2.21
      v.copy(horiz)
        .multiplyScalar(Math.cos(angle))
        .addScaledVector(vert, Math.sin(angle))
        .addScaledVector(w.axis, -0.15 - 0.85 * b)
        .normalize()
      const extent = Math.max(4.7, scale * 3.8) * (0.26 + 0.83 * q) * impactSize
      const half = extent * 0.14 * (1 - 0.72 * u)
      p.copy(o)
        .addScaledVector(v, extent * u * (1.68 - 0.68 * u) + half)
        .addScaledVector(up, -0.63 * u * u)
      x.copy(v).multiplyScalar(half)
      y.crossVectors(x, view)
        .normalize()
        .multiplyScalar(scale * (0.037 + 0.104 * b))
      quad(p, x, y, 1, fire, fire * 0.56, fire * 0.155)
    }
  }

  // A closed-form drag trajectory gives the same plume on backward seeks.
  // Each system has a separate random subsequence, independent of render order.
  function plume(hit: Impact, t: number, slot: number) {
    const age = t - hit.birth
    if (age < 0 || age >= 1.7) return
    if (age <= 0.45 && slot < 4) {
      const u = age / 0.45
      const energy = 20 * (u < 0.1 ? 0.3 + 7 * u : (1 - u) / 0.9)
      const base = slot * 4
      hit.position.toArray(h.state.lamps.value.elements, base)
      h.state.lamps.value.elements[base + 3] = 1 / 400
      const colors = h.state.colors.value.elements
      colors[base] = lightColor.r * energy
      colors[base + 1] = lightColor.g * energy
      colors[base + 2] = lightColor.b * energy
    }
    for (let j = 0; j < 95; j++) {
      const smoke = j < 9,
        fire = j >= 9 && j < 19,
        spark = j >= 19 && j < 65
      const seed = hit.seed + j * 13
      const duration = smoke
        ? 1 + 0.6 * hash(seed)
        : fire
          ? 0.35 + 0.25 * hash(seed)
          : spark
            ? 0.3 + 0.4 * hash(seed)
            : 0.9 + 0.8 * hash(seed)
      const u = age / duration
      if (u >= 1) continue
      const h = hash(seed + 1),
        k = hash(seed + 2)
      const scale = (fire ? 0.54 : 1) * impactSize
      const radius = (smoke ? 0.8 : fire ? 0.6 : spark ? 0.3 : 0.6) * Math.cbrt(hash(seed + 3))
      const speed = smoke ? 1 + 3 * k : fire ? 1 + 4 * k : spark ? 8 + 16 * k : 2 + 5 * k
      const a = Math.PI * 2 * hash(seed + 4)
      const b = 2 * hash(seed + 5) - 1
      const r = Math.sqrt(1 - b * b)
      v.set(Math.cos(a) * r, b, Math.sin(a) * r)
      const drag = smoke ? 1.5 : fire ? 0 : spark ? 2 : 1.2
      const gravity = smoke || fire ? 0 : spark ? -7.848 : 0.4905
      const dt = drag ? (1 - Math.exp(-drag * age)) / drag : age
      p.copy(hit.position).addScaledVector(v, (radius + speed * dt) * scale)
      if (gravity !== 0) p.y += (gravity * (age - dt)) / drag
      if (smoke || fire) {
        const angle = hash(seed + 6) * Math.PI * 2 + (smoke ? (hash(seed + 7) - 0.5) * 0.87266 * age : 0)
        const size = smoke
          ? (2 + 1.4 * h) * (0.5 + 1.2 * u) * impactSize
          : (1.8 + 1.4 * h) * (0.5 + 0.8 * u) * scale * 0.64
        const d = 0.5 * size * Math.cos(angle),
          e = 0.5 * size * Math.sin(angle)
        x.copy(screenX).multiplyScalar(d).addScaledVector(screenY, e)
        y.copy(screenY).multiplyScalar(d).addScaledVector(screenX, -e)
        if (smoke) quad(p, x, y, 2, 1, 1, 1, 0.6 * Math.min(u / 0.1, (1 - u) / 0.9), Math.floor(u * 4))
        else quad(p, x, y, 3, 1, 0.68, 0.4, 0.51 * (u < 0.2 ? 1 - 0.5 * u : (0.9 * (1 - u)) / 0.8))
      } else if (spark) {
        const size = 0.05 + 0.08 * h
        v.multiplyScalar(speed * scale * Math.exp(-drag * age)).addScaledVector(up, gravity * dt)
        const len = size * 2.5 + v.length() * 0.05
        x.copy(v)
          .addScaledVector(look, -v.dot(look))
          .normalize()
          .multiplyScalar(len * 0.5)
        y.crossVectors(x, look)
          .normalize()
          .multiplyScalar(size * 0.5)
        const heat = hash(seed + 8)
        p.addScaledVector(x, -0.6)
        quad(p, x, y, 4, 1, 0.56 + 0.39 * heat, 0.12 + 0.7 * heat, saturate((1 - u) / 0.4))
      } else {
        const phase = hash(seed + 9) * Math.PI * 2 + age * 3.14
        p.x += Math.sin(phase) * dt * 1.5
        p.y += Math.cos(phase + hash(seed + 10) * 6.28) * dt * 1.5
        p.z += Math.sin(phase + hash(seed + 11) * 6.28) * dt * 1.5
        const s = (0.05 + 0.07 * h) * (0.5 - 0.4 * u)
        quad(
          p,
          x.copy(screenX).multiplyScalar(s),
          y.copy(screenY).multiplyScalar(s),
          5,
          1,
          1,
          1,
          saturate((1 - u) * 2),
        )
      }
    }
    if (age < 0.16) {
      const u = age / 0.16
      const s = 2 * 0.29 * 0.64 * (u < 0.25 ? 0.3 + 2.8 * u : 1 - (0.6 * (u - 0.25)) / 0.75) * impactSize
      const a = 0.51 * (u < 0.4 ? 1 - 0.5 * u : (0.8 * (1 - u)) / 0.6)
      quad(
        hit.position,
        x.copy(screenX).multiplyScalar(s),
        y.copy(screenY).multiplyScalar(s),
        6,
        1,
        0.68,
        0.4,
        a,
      )
    }
  }

  return {
    draw(f: Frame) {
      n = 0
      const s = h.at(f.t)
      time.value = f.marks.game?.x ?? f.t
      screenX.setFromMatrixColumn(f.camera.matrixWorld, 0)
      screenY.setFromMatrixColumn(f.camera.matrixWorld, 1)
      f.camera.getWorldDirection(look)
      quarry.draw(f.t, screenX, screenY, look, quad)
      for (let i = 0; i < hits.length; i++) plume(hits[i], f.t, i + 2)
      const waves = frames.get(s.marks)
      if (waves) for (const w of waves) blast(f.camera.position, w, f.t - s.t)
      mesh.visible = n > 0
      if (n > 0) {
        g.setDrawRange(0, (n / 4) * 6)
        for (const attr of [position, style, color]) {
          attr.clearUpdateRanges()
          attr.addUpdateRange(0, n * attr.itemSize)
          attr.needsUpdate = true
        }
      }
    },
    dispose() {
      mesh.removeFromParent()
      mat.dispose()
      g.dispose()
    },
  }
}
