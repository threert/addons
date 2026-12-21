import * as T from 'three/webgpu'
import { attribute, positionView, texture, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { Stream, V3, brake, ease, frame, lerp, map, rotation, sat, surface, turnY } from './stream.ts'
import type { V } from './stream.ts'

const shade = wgslFn(/* wgsl */ `
fn floret(tc:vec4f,lit:vec4f,depth:f32,img:vec4f)->vec4f{
  let fade=lit.w*smoothstep(.21,.74,depth);
  if(tc.z<0.){
    let p=tc.xy;
    let t=tc.w;
    let r=length(p);
    let a=atan2(p.y,p.x+.00001);
    let q=1.-smoothstep(.1,.53,t);
    let gap=1.-smoothstep(.13,.41,r);
    let ring=exp2(-pow(abs(r-(.15+.69*(1.-pow(1.-t,4.))))*54.,2.));
    let flash=1.-smoothstep(.043,.108+.069*q,r);
    let rays=pow(abs(cos(a*3.+.24)),18.)*exp2(-r*5.);
    var c=vec3f(.047,.038,.24)*gap+vec3f(.22,.69,1.65)*ring*(.44+.37*sin(a*4.+4.*t));
    c+=vec3f(1.15,2.15,3.95)*(rays*(1.1+q)+.72*exp2(-r*r*24.));
    c+=vec3f(4.8,4.05,2.12)*flash*(.66+.5*q);
    return vec4f(c,gap*.95+ring*.41)*fade*(1.-smoothstep(.85,1.,r));
  }
  let opacity=fade*smoothstep(tc.w,tc.w+.18,img.a);
  return vec4f(img.rgb*lit.rgb,img.a*tc.z)*opacity;
}
`)

interface Flight {
  origin: V
  v: V
  seed: number
  curl: number
  scale: number
  lift: number
  birth: number
  life: number
  index: number
}
const width = [0.039, 0.157, 0.25, 0.303, 0.322, 0.271, 0.172]

// Retain only launch conditions. Replacing a full slot retires the old particle
// on that tick, including when an earlier strike is interrupted by another one.
function emissions(h: Host) {
  const active = new Map<V, Flight[]>()
  const slots: Flight[] = []
  for (const { marks: m } of h.samples) {
    if (!m.pollen) continue
    const now = m.pollen.x
    for (let i = 0; m['p' + i]; i++) {
      const id = 'p' + i
      const { x: index, y: age, z: life } = m[id + 'K']
      const { x: scale, y: seed, z: curl } = m[id + 'R']
      slots[index] = {
        index,
        origin: m[id],
        v: m[id + 'E'],
        scale,
        seed,
        curl,
        lift: m[id + 'H'].x,
        birth: now - age,
        life,
      }
    }
    active.set(
      m.pollen,
      slots.filter(p => p && now - p.birth < p.life),
    )
  }
  return active
}

export async function floret(h: Host) {
  const sparkSize = h.params.sparkSize ?? 1
  const petalSize = h.params.petalSize ?? 1
  const atlas = await map('Silk.png')
  const uv = attribute('sUV', 'vec4')
  const mat = surface('Iris pollen')
  mat.fragmentNode = shade(uv, attribute('sLit', 'vec4'), positionView.z.negate(), texture(atlas, uv.xy))
  const stream = new Stream(mat, 142, 8192)
  h.root.add(stream.mesh)
  const active = emissions(h)
  const p = new V3(),
    v = new V3(),
    dir = new V3(),
    cross = new V3(),
    ridge = new V3()
  const eye = new V3(),
    right = new V3(),
    up = new V3(),
    view = new V3()
  const a = new V3(),
    b = new V3(),
    c = new V3(),
    d = new V3(),
    e = new V3()
  const x = new V3(),
    y = new V3(),
    z = new V3()
  const span = new V3(),
    rib = new V3(),
    center = new V3()
  const rot = new T.Quaternion(),
    delta = new T.Quaternion(),
    basis = new T.Matrix4()
  function pose(size: number) {
    x.set(size, 0, 0).applyQuaternion(rot)
    y.set(0, size, 0).applyQuaternion(rot)
    z.set(0, 0, -size).applyQuaternion(rot)
  }
  function add(
    point: V,
    u: number,
    v: number,
    r: number,
    g: number,
    b: number,
    w: number,
    opacity: number,
    erode = -0.2,
  ) {
    stream.add(point, u / 1024, 1 - v / 512, opacity, erode, r, g, b, w)
  }
  function spark(at: V, hx: V, hy: V, k: number, r: number, g: number, blue: number, opacity: number) {
    const u = k === 1 ? 960 : 832,
      v = k === 2 ? 448 : 320
    const first = stream.count
    add(e.copy(at).sub(hx).add(hy), u - 58, v - 58, r, g, blue, opacity, 0.24)
    add(e.copy(at).add(hx).add(hy), u + 58, v - 58, r, g, blue, opacity, 0.24)
    add(e.copy(at).sub(hx).sub(hy), u - 58, v + 58, r, g, blue, opacity, 0.24)
    add(e.copy(at).add(hx).sub(hy), u + 58, v + 58, r, g, blue, opacity, 0.24)
    stream.grid(first, 1, 1)
  }
  function impact(o: V, axis: V, across: V, depth: V, k: V, m: V) {
    const u = k.y / k.z,
      glow = 1 - ease((u - 0.3) * 1.7),
      punch = 1 - ease((u - 0.12) * 2.13)
    const size = m.x * sparkSize,
      seed = m.y
    const at = p.copy(eye).sub(o).normalize().multiplyScalar(0.115).add(o)
    const r0 = size * (0.32 + 0.22 * brake(u * 2.9))
    const first = stream.count
    for (let j = 0; j < 4; j++) {
      const sx = (j & 1) * 2 - 1,
        sy = (j >> 1) * 2 - 1
      stream.add(
        d
          .copy(at)
          .addScaledVector(right, sx * r0)
          .addScaledVector(up, sy * r0),
        sx,
        sy,
        -1,
        u,
        1,
        1,
        1,
        glow,
      )
    }
    stream.grid(first, 1, 1)
    spark(
      o,
      a.copy(right).multiplyScalar(0.74 * size),
      b.copy(up).multiplyScalar(0.53 * size),
      0,
      0.52,
      0.62,
      1,
      0.58 * glow,
    )
    for (let j = 0; j < 4 + k.x; j++) {
      const q = seed + j * 2.39,
        s = Math.sin(q),
        cs = Math.cos(q),
        side = (j & 1) === 0 ? 1 : -1,
        main = j < 2
      const age = sat((u - (main ? 0 : 0.023 * j - 0.035)) * (main ? 1 : 1.37))
      if (age >= 1 || (!main && age <= 0)) continue
      dir
        .copy(axis)
        .multiplyScalar(side)
        .addScaledVector(
          across,
          main ? 0.125 * s : side * (j === 2 ? 0.69 : j === 3 ? -0.79 : j === 4 ? 1.55 : -1.72) + 0.29 * s,
        )
        .addScaledVector(depth, main ? 0.17 * cs : 0.52 * cs + 0.24 * side)
        .normalize()
      cross.crossVectors(dir, d.copy(eye).sub(o)).normalize()
      ridge.crossVectors(cross, dir)
      const length = size * (main ? 1.04 + 0.21 * cs : 0.72 + 0.22 * s)
      const tail = ease((age - 0.18) * 1.28)
      const reach = (main ? 0.7 : 0.22) + (main ? 0.29 : 0.78) * brake(age * 4.7) + 0.12 * age
      const width = (0.129 + 0.021 * s) * size * (main ? 1.15 : 0.77) * (1 - 0.73 * tail)
      const fade = (main ? 1 : 0.83) * (1 - ease((age - 0.38) * 1.61)),
        crop = -0.19 + 0.59 * tail
      const first = stream.count
      for (let l = 0; l < 3; l++) {
        const x = l * 0.5,
          v = ((j + Math.floor(seed)) & 1) * 128
        a.copy(o).addScaledVector(dir, lerp(0.91 * tail, reach, x) * length)
        b.copy(cross)
          .addScaledVector(ridge, 0.39 * s + 0.16 * x)
          .multiplyScalar(width * side)
        add(
          c.copy(a).sub(b),
          8 + 1008 * x,
          v + 6,
          1.08 + 0.22 * s,
          1.67 - 0.49 * x,
          2.34 - 0.73 * x,
          fade,
          0.94,
          crop,
        )
        add(
          c.copy(a).add(b),
          8 + 1008 * x,
          v + 122,
          1.08 + 0.22 * s,
          1.67 - 0.49 * x,
          2.34 - 0.73 * x,
          fade,
          0.94,
          crop,
        )
      }
      stream.grid(first, 2, 1)
    }
    const core = size * (0.35 - 0.18 * u) * (0.75 + 0.25 * punch)
    spark(
      o,
      a.copy(right).multiplyScalar(core),
      b.copy(up).multiplyScalar(core),
      0,
      0.63,
      1.02,
      1.84,
      0.88 * glow,
    )
    spark(o, a, b.multiplyScalar(0.72), 1, 1.37, 1.73, 2.1, glow)
    stream.patch(o.dot(view))
  }
  function petal(size: number, q: number, age: number, fade: number) {
    const wave = Math.sin(7 * age + q),
      twist = 0.064 * wave
    rotation(rot, 39 * wave + 21, q * 73 + age * 147, q * 132 + age * (176 + 81 * Math.sin(q)))
    pose(size)
    const first = stream.count
    for (let j = 0; j <= 6; j++) {
      const u = j / 6
      for (let k = 0; k <= 4; k++) {
        const v = 0.5 * k - 1
        const notch = j === 6 ? (k === 2 ? 0.099 : 0.065 * v * v) : 0
        const bend = (0.52 + 0.15 * wave) * u * (1 - u) - 0.098 * u * v * v + twist * v * u
        d.copy(p)
          .addScaledVector(x, v * width[j] + twist * u * u)
          .addScaledVector(y, u - 0.53 - notch)
          .addScaledVector(z, bend)
        const silk = 1.03 + 0.22 * v * wave + 0.12 * u
        add(
          d,
          640 + 99 * v,
          484 - 200 * u,
          silk * (1 + 0.18 * Math.sin(q)),
          0.91 * silk,
          1.26 * silk,
          fade,
          0.89,
        )
      }
    }
    stream.grid(first, 6, 4)
  }

  function butterfly(size: number, q: number, age: number, fade: number) {
    const beat = q + age * (32 + 5 * Math.cos(q)),
      bank = Math.sin(q + age * 5.2)
    frame(x, y, z, dir)
    rot
      .setFromRotationMatrix(basis.makeBasis(x, y, z.negate()))
      .multiply(rotation(delta, -35 - 16 * bank, 0, 29 * bank))
    pose(size)
    spark(
      p,
      a.copy(right).multiplyScalar(size * 0.81),
      b.copy(up).multiplyScalar(size * 0.81),
      0,
      0.81,
      0.62,
      1.34,
      0.34 * fade,
    )
    const far = x.dot(a.copy(eye).sub(p)) > 0 ? -1 : 1
    for (let pass = 0; pass < 2; pass++) {
      const side = pass === 0 ? far : -far
      for (let pair = 0; pair < 2; pair++) {
        const hind = pair === 0,
          first = stream.count
        for (let j = 0; j <= 4; j++) {
          const u = j * 0.25,
            theta = 0.38 + 0.86 * Math.sin(beat - 0.57 * u - (hind ? 0.32 : 0)) + 0.12 * side * bank
          span
            .copy(x)
            .multiplyScalar(side * Math.cos(theta))
            .addScaledVector(y, Math.sin(theta))
          rib
            .copy(y)
            .multiplyScalar(Math.cos(theta))
            .addScaledVector(x, -side * Math.sin(theta))
          const gleam = 0.9 + 0.22 * Math.cos(theta * 2 + bank) + 0.16 * u
          for (let k = 0; k <= 3; k++) {
            const v = k / 3,
              chord = hind ? (0.14 - v) * 0.446 : (0.85 - v) * 0.49
            d.copy(p)
              .addScaledVector(span, 0.012 + 0.52 * u)
              .addScaledVector(z, chord)
              .addScaledVector(rib, u * (0.062 - 0.23 * chord * chord - 0.043 * v))
            add(
              d,
              (hind ? 256 : 0) + 3 + 250 * u,
              259 + 250 * v,
              gleam * (1 + 0.34 * bank),
              gleam,
              1.45 * gleam,
              fade,
              0.87,
            )
          }
        }
        stream.grid(first, 4, 3)
      }
      const k = stream.count
      add(d.copy(p).addScaledVector(z, 0.092), 960, 448, 0.37, 0.28, 0.95, fade, 1)
      add(
        d
          .copy(p)
          .addScaledVector(z, 0.09)
          .addScaledVector(x, 0.014 * side),
        960,
        448,
        0.37,
        0.28,
        0.95,
        fade,
        1,
      )
      add(
        d
          .copy(p)
          .addScaledVector(z, 0.24)
          .addScaledVector(x, 0.09 * side)
          .addScaledVector(y, 0.033),
        960,
        448,
        1,
        0.87,
        1.72,
        fade,
        1,
      )
      stream.triangle(k, k + 1, k + 2)
    }
    const body = stream.count
    for (let j = 0; j < 3; j++) {
      center.copy(p).addScaledVector(z, j === 0 ? -0.237 : j === 1 ? 0.047 : 0.134)
      const w = j === 0 ? 0.004 : j === 1 ? 0.029 : 0.012
      for (let i = 0; i <= 4; i++) {
        d.copy(center).addScaledVector(i & 1 ? y : x, i === 2 || i === 3 ? -w : w)
        if (j === 2) add(d, 960, 448, 0.89, 0.74, 1.52, fade, 1)
        else add(d, 960, 448, 0.074, 0.029, 0.36, fade, 1)
      }
    }
    stream.grid(body, 2, 4)
  }

  function drifting(f: Flight, age: number) {
    const t = sat(age / f.life),
      q = f.seed
    const mote = f.index >= 118,
      wing = f.index >= 88 && !mote
    const fade = 1 - ease((t - 0.57) * 2.33),
      grow = mote ? 1 : 0.34 + 0.66 * ease(t * 8)
    const size = f.scale * grow * (0.41 + 0.59 * fade)
    turnY(f.v, f.curl * (0.38 * brake(t * 2) + 0.62 * t), v)
    p.copy(f.origin).addScaledVector(v, 0.8 * brake(t * (mote ? 1.09 : 1.56)) + 0.2 * t)
    if (mote) {
      p.y += f.lift * t * t
      dir.copy(v).projectOnPlane(view).normalize()
      if (dir.lengthSq() < 0.1) dir.copy(up)
      cross.crossVectors(dir, view)
      const pulse = 0.8 + 0.2 * Math.sin(23 * t + q)
      spark(
        p,
        cross.multiplyScalar(size * 0.66),
        dir.multiplyScalar(size * (1 + 1.65 * (1 - brake(t * 2)))),
        2,
        1 + 0.33 * Math.sin(q),
        0.87,
        1.58,
        pulse * fade,
      )
    } else if (wing) {
      p.y +=
        f.lift * (0.61 * brake(t) + 0.39 * t) + 0.103 * Math.sin(q + 10 * t) + 0.028 * Math.sin(36 * age + q)
      turnY(v, f.curl * 0.51 + 0.34 * Math.sin(q + 6 * t), dir)
      butterfly(size, q, age, fade * grow)
    } else {
      p.y += 4 * t * (1 - t) * f.lift - 0.91 * t * t + 0.071 * Math.sin(q + 13 * t)
      petal(size * petalSize, q, age, fade * grow)
    }
    stream.patch(p.dot(view))
  }

  function draw(f: Frame) {
    const m = f.marks
    if (!m.pollen) {
      stream.flush()
      return
    }
    eye.copy(f.camera.position)
    right.set(1, 0, 0).applyQuaternion(f.camera.quaternion)
    up.set(0, 1, 0).applyQuaternion(f.camera.quaternion)
    view.set(0, 0, -1).applyQuaternion(f.camera.quaternion)
    const time = m.pollen.x
    for (let i = 0; i < 6; i++) {
      const k = 'h' + i
      if (m[k]) impact(m[k], m[k + 'A'], m[k + 'B'], m[k + 'C'], m[k + 'K'], m[k + 'R'])
    }
    const flights = active.get(m.pollen)
    if (flights) for (const fly of flights) drifting(fly, time - fly.birth)
    for (let i = 0; i < 3; i++) {
      const fade = ease((m.pollen.y - 0.41 - i * 0.22) * 7)
      if (fade <= 0) continue
      const theta = time * (1.72 + 0.25 * i) + i * 2.09
      p.set(Math.sin(theta), 0, -Math.cos(theta))
        .multiplyScalar(0.61 + 0.083 * Math.sin(4 * theta))
        .add(m.chest)
      p.y += -0.14 + 0.37 * Math.sin(1.94 * theta + i)
      dir.set(Math.cos(theta), 0, Math.sin(theta))
      butterfly(0.215 * fade, 2.3 * i, time, fade)
      stream.patch(p.dot(view))
    }
    stream.flush()
  }
  function dispose() {
    stream.dispose()
    atlas.dispose()
    active.clear()
  }
  return { draw, dispose }
}
