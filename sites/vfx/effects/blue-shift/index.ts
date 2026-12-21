import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import {
  attribute,
  wgslFn,
  normalView,
  normalLocal,
  positionViewDirection,
  float,
  vec3,
  uniform,
} from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [0.12, 0.57, 1]
export const parameters = [
  {
    id: 'height',
    label: 'Flight height',
    value: 5,
    min: 1,
    max: 9,
    step: 0.1,
  },
]

const { sin, cos, pow, sqrt, PI, abs, max, min } = Math,
  TAU = PI * 2
const clamp = (x: number) => min(max(x, 0), 1)
function step(a: number, b: number, x: number) {
  const f = clamp((x - a) / (b - a))
  return f * f * (3 - 2 * f)
}
const frac = (x: number) => x - Math.floor(x)
const rand = (i: number) => frac(sin(i * 331.4398 + 88) * 37812.343)
type Color = [number, number, number]
const gold: Color = [5.4, 2.1, 0.27],
  yellow: Color = [8, 5.1, 1.67],
  amber: Color = [3.8, 0.238, 0.014],
  spark: Color = [5, 1.17, 0.104],
  red: Color = [2.4, 0.029, 0.003],
  dark: Color = [0.026, 0.002, 0.008],
  blue: Color = [0.06, 2.5, 4.3],
  white: Color = [7, 6, 4.25]
const V = T.Vector3,
  Y = new V(0, 1, 0)
type Vec = T.Vector3
// Longitudinal striations cut through each stroke. A second profile is used for soft light.
const brush = wgslFn(`
fn strokeInk(ink:vec4f, q:vec3f) -> vec4f {
  let u=q.x;
  let v=q.y;
  let dx=clamp(fwidth(v)*1.2,0.,1.);
  if(q.z>2.5){
    return vec4f(ink.rgb,ink.a*pow(max(0.,1.-abs(v)),2.4));
  }
  if(q.z>1.5){
    let r=length(q.xy);
    return vec4f(ink.rgb,ink.a*pow(max(0.,1.-r),3.4));
  }
  if(q.z<.5){return ink;}
  let a=sin(v*32.+u*7.)*.52+sin(v*58.-u*4.)*.3+sin(v*106.+u*23.)*.18;
  let tooth=smoothstep(-.45,.23,a+u*.7-.25);
  let edge=1.-smoothstep(.71,1.,abs(v));
  let hot=mix(pow(max(0.,1.-abs(v+.48)),5.),.12,dx);
  let body=mix(.19+.6*tooth,.74,dx);
  return vec4f(ink.rgb*(.47+hot*1.62)+vec3f(.5,.44,.14)*hot*1.72,ink.a*edge*(body+hot*.35));
}`)
const plasma = wgslFn(`
fn moltenGlass(dir:vec3f, t:f32, fever:f32) -> vec3f {
  let n=normalize(dir);
  let warp=cos(n.xyz*4.+n.yzx*3.1+t*4.)*.31 + sin(n.zxy*6.-t*5.)*.22;
  let a=n+warp*.63;
  let v=sin(a.x*8.+a.y*5.+t*6.) + cos(a.z*7.+a.y*7.-t*5.);
  let veins=pow(max(0.,1.-abs(v)),3.);
  let swash=sin(n.y*18.+v*1.6+2.*n.z+t*5.);
  let strands=veins*.75+pow(max(0.,swash),7.)*.35;
  let lit=vec3f(1.52,.082,.003)*(.31+v*.17)+vec3f(4.,1.92,.22)*strands;
  return lit*(.085+fever*1.35) + vec3f(.9,.34,.03)*pow(fever,6.);
}`)
// Reuse the same allocation for all strips, streaks, fragments and light halos.
function batch(root: T.Group, n: number, add: boolean) {
  const g = new T.BufferGeometry(),
    arr = new Float32Array(n * 10)
  const buf = new T.InterleavedBuffer(arr, 10).setUsage(T.DynamicDrawUsage)
  g.setAttribute('position', new T.InterleavedBufferAttribute(buf, 3, 0))
  g.setAttribute('ink', new T.InterleavedBufferAttribute(buf, 4, 3))
  g.setAttribute('brushCoord', new T.InterleavedBufferAttribute(buf, 3, 7))
  const idx = new Uint16Array(n * 3)
  const id = new T.BufferAttribute(idx, 1).setUsage(T.DynamicDrawUsage)
  g.setIndex(id)
  const mat = new T.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: add ? T.AdditiveBlending : T.NormalBlending,
  })
  mat.forceSinglePass = true
  const frag = brush(attribute('ink', 'vec4'), attribute('brushCoord', 'vec3')) as T.Node<'vec4'>
  mat.colorNode = frag.rgb
  mat.opacityNode = frag.a
  const obj = new T.Mesh(g, mat)
  obj.frustumCulled = false
  obj.renderOrder = add ? 62 : 60
  root.add(obj)
  let l = 0,
    k = 0
  function vert(x: number, y: number, z: number, c: Color, a: number, u: number, v: number, b: number) {
    arr[l++] = x
    arr[l++] = y
    arr[l++] = z
    arr[l++] = c[0]
    arr[l++] = c[1]
    arr[l++] = c[2]
    arr[l++] = a
    arr[l++] = u
    arr[l++] = v
    arr[l++] = b
  }
  function join() {
    const p = l / 10 - 4
    idx[k++] = p
    idx[k++] = p + 1
    idx[k++] = p + 2
    idx[k++] = p + 2
    idx[k++] = p + 1
    idx[k++] = p + 3
  }
  function bar(
    i: number,
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    c: Color,
    a: number,
    u: number,
    b = 0,
  ) {
    vert(x - dx, y - dy, z - dz, c, a, u, -1, b)
    vert(x + dx, y + dy, z + dz, c, a, u, 1, b)
    if (i) join()
  }
  function finish() {
    if (l > n * 10 || k > n * 3) throw Error('Overflow ' + l + ' ' + k)
    obj.visible = k > 0
    if (!obj.visible) return
    g.setDrawRange(0, k)
    buf.clearUpdateRanges()
    buf.addUpdateRange(0, l)
    buf.needsUpdate = true
    id.clearUpdateRanges()
    id.addUpdateRange(0, k)
    id.needsUpdate = true
    l = k = 0
  }
  return {
    bar,
    vert,
    join,
    finish,
    dispose() {
      g.dispose()
      mat.dispose()
    },
  }
}
type Ink = ReturnType<typeof batch>
export function create(h: Host) {
  const end = h.at(6.5).marks.blade!.clone()
  // Cache the short flight once and interpolate it for subframe points on the trail.
  const flight = Array.from({ length: 42 }, (_, i) => h.at((158 + i) / 60).marks.blade!.clone())
  const launch = h.at(h.release + 0.07).marks.blade!.clone()
  const strikeTimes = [3.65, 4.48, 5.54],
    cutScales = [1.61, 1, 0.24, 0.094]
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group()
      const fire = batch(object, 22528, true),
        ink = batch(object, 6144, false)
      const coreGeo = new T.SphereGeometry(1, 48, 32)
      const coreMat = new T.MeshBasicNodeMaterial()
      const rim = float(1).sub(normalView.dot(positionViewDirection).abs())
      const heat = uniform(0),
        clock = uniform(0)
      coreMat.colorNode = vec3(0.008, 0.001, 0.009)
        .add(vec3(0.25, 0.011, 0.001).mul(rim))
        .add(vec3(7, 1.64, 0.09).mul(rim.pow(2.6)))
        .add(vec3(8, 5, 2).mul(rim.pow(7)))
        .add(plasma(normalLocal, clock, heat) as T.Node<'vec3'>)
      const core = new T.Mesh(coreGeo, coreMat)
      object.add(core)
      const plane = new T.Quaternion(),
        axis = new V()
      const right = new V(),
        up = new V(),
        view = new V()
      const p = new V(),
        d = new V(),
        pt = new V()
      // Lens-like glows remain attached to positions in the scene.
      function glow(o: Vec, x: number, y: number, c: Color, a: number) {
        for (let i = -1; i <= 1; i += 2) {
          fire.bar(
            i + 1,
            o.x + i * right.x * x,
            o.y + i * right.y * x,
            o.z + i * right.z * x,
            up.x * y,
            up.y * y,
            up.z * y,
            c,
            a,
            i,
            2,
          )
        }
      }
      function kite(
        b: Ink,
        x: number,
        y: number,
        z: number,
        lx: number,
        ly: number,
        lz: number,
        w: number,
        c: Color,
        a: number,
      ) {
        d.set(lx, ly, lz).cross(view).setLength(w)
        b.vert(x - lx, y - ly, z - lz, c, a * 0.12, 0, 0, 0)
        b.vert(x + d.x, y + d.y, z + d.z, c, a, 0, 0, 0)
        b.vert(x - d.x, y - d.y, z - d.z, c, a, 0, 0, 0)
        b.vert(x + lx * 0.48, y + ly * 0.48, z + lz * 0.48, c, a, 0, 0, 0)
        b.join()
      }
      // A tapered writing stroke along a sloping, possibly helical orbit.
      function arc(
        b: Ink,
        o: Vec,
        r: number,
        y: number,
        ang: number,
        span: number,
        w: number,
        c: Color,
        alpha: number,
        slope = 0,
        phase = 0,
        lift = 0,
        dr = 0,
        tilt = 0.67,
        style = 0,
        q?: T.Quaternion,
      ) {
        if (alpha < 0.008 || r < 0.001 || w < 0.0001) return
        const N = Math.ceil(abs(span) * 9) + 5
        for (let i = 0; i <= N; i++) {
          const u = i / N,
            a = ang - span * (1 - u),
            rad = r + dr * (1 - u)
          const X = cos(a),
            Z = sin(a),
            sn = sin(a + phase)
          const ww = w * sqrt(max(0, sin(u * PI))) * (0.12 + 1.14 * u)
          p.set(X * rad, y + slope * sn * rad - lift * (1 - u), Z * rad)
          d.set(X * ww * tilt, ww * (1 - abs(tilt) + slope * sn * tilt), Z * ww * tilt)
          if (q) {
            p.applyQuaternion(q)
            d.applyQuaternion(q)
          }
          b.bar(i, p.x + o.x, p.y + o.y, p.z + o.z, d.x, d.y, d.z, c, alpha * min(1, u * 2.6), u, style)
        }
      }
      function update({ time: t }: Frame) {
        const s = h.at(t),
          o = s.marks.blade ?? end
        right.set(1, 0, 0).applyQuaternion(h.camera.quaternion)
        up.set(0, 1, 0).applyQuaternion(h.camera.quaternion)
        view.set(0, 0, 1).applyQuaternion(h.camera.quaternion)
        axis.copy(s.marks.bladeUp ?? Y).normalize()
        plane.setFromUnitVectors(Y, axis)
        const rise = step(0.06, 0.39, t),
          charge = step(0.35, 2.36, t)
        const impact = step(3.12, 3.55, t),
          grind = step(3.35, 5.34, t)
        const inward = step(5.93, 6.48, t),
          final = step(6.46, 6.58, t),
          fade = 1 - step(6.63, 7.29, t)
        const power =
          rise * (0.124 + 0.367 * charge + 0.09 * step(2.52, 2.86, t) + impact * 1.32 + grind * 0.85)
        const a0 = t * 5 + charge * t * 3.5 + (t > 2.6 ? (t - 2.6) * 2 : 0) + inward * 4
        const ball = power * (1.21 + 0.04 * sin(14 * t) - 0.76 * inward + 1.26 * final) * fade
        const R = power * (4.91 + 0.17 * sin(t * 7)) * (1 - 0.81 * inward) * (1 - final)
        core.visible = ball > 0.005
        if (core.visible) {
          core.position.copy(o)
          core.scale.setScalar(ball)
          clock.value = t
          heat.value =
            step(2.52, 2.68, t) * (1 - step(2.7, 3, t)) +
            step(3.11, 3.2, t) * (1 - step(3.2, 3.51, t)) +
            step(6.17, 6.49, t) * (1 - step(6.49, 6.76, t) * 0.56)
          glow(o, ball * 5.3, ball * 5.3, red, 0.38)
          glow(o, ball * 8.2, ball * 0.25, gold, 0.56)
          glow(o, ball * 2.3, ball * 0.55, spark, 0.56)
          for (let i = 0; i < 5; i++) {
            const r = ball * (1.02 + 0.21 * rand(i))
            arc(
              fire,
              o,
              r,
              0,
              a0 * (i % 2 ? 1 : -1) + i,
              3.95,
              ball * (i % 2 ? 0.066 : 0.135),
              i === 2 ? blue : i % 2 ? yellow : amber,
              0.98,
              0.8 * sin(i * 2),
              i * 11,
              0,
              0,
              0.44,
              1,
              plane,
            )
          }
        }
        if (R > 0.001) {
          // Four recurved black blades, double gilded edge, pointed backs and trailing sparks.
          for (let j = 0; j < 4; j++) {
            const beta = a0 + (j * PI) / 2
            for (let m = 0; m < 4; m++) {
              const b = m === 0 ? ink : fire
              for (let i = 0; i <= 30; i++) {
                const u = i / 30,
                  a = beta + 1.32 * u - 0.86 * u * u,
                  x = cos(a),
                  z = sin(a)
                const r = R * (0.1 + 0.92 * u),
                  w = R * pow(sin(PI * u), 0.84) * (0.266 - 0.145 * u)
                const edge = m === 0 ? 0 : m === 1 ? -0.84 : m === 2 ? 0.85 : -0.41
                const thickness =
                  m === 0 ? w : m === 1 ? w * 0.33 + 0.004 * R : m === 2 ? w * 0.133 + 0.004 * R : w * 0.049
                const crest =
                  sin(PI * u) * R * (0.128 + 0.02 * cos(t * 10)) + (j % 2 ? 1 : -1) * R * 0.088 * u * u
                p.set(r * x - edge * w * z, crest + edge * w * 0.85, r * z + edge * w * x).applyQuaternion(
                  plane,
                )
                d.set(-z * thickness, thickness * 0.85, x * thickness).applyQuaternion(plane)
                b.bar(
                  i,
                  p.x + o.x,
                  p.y + o.y,
                  p.z + o.z,
                  d.x,
                  d.y,
                  d.z,
                  m === 0 ? dark : m === 1 ? gold : m === 2 ? red : amber,
                  m === 0 ? 0.92 : 1,
                  u,
                  m === 1 ? 1 : 0,
                )
              }
            }
            const trailY = (j % 2 ? 1 : -1) * R * 0.088
            const a = beta + 0.46
            const tip = pt
              .set(R * cos(a), trailY, R * sin(a))
              .applyQuaternion(plane)
              .add(o)
            glow(tip, 0.61 * R, 0.51 * R, red, 0.32)
            glow(tip, 0.22 * R, 0.22 * R, gold, 0.51)
            const sparkle = pow(0.5 + 0.5 * sin(j * 1.57 + t * 13.7), 7) * 0.81
            glow(tip, 0.61 * R, 0.036 * R, yellow, sparkle)
            glow(tip, 0.026 * R, 0.43 * R, yellow, sparkle)
            arc(
              fire,
              o,
              R,
              trailY,
              a,
              1.34,
              0.19 * R,
              red,
              0.53,
              0.13,
              -a,
              0.04 * R,
              -0.21 * R,
              0.31,
              3,
              plane,
            )
            arc(
              fire,
              o,
              R,
              trailY,
              a,
              1.38,
              0.082 * R,
              amber,
              0.9,
              0.13,
              -a,
              0.04 * R,
              -0.21 * R,
              0.31,
              1,
              plane,
            )
            arc(
              fire,
              o,
              R * 1.016,
              trailY,
              beta + 0.445,
              1.43,
              0.015 * R,
              yellow,
              0.9,
              0.13,
              -a,
              0.045 * R,
              -0.16 * R,
              0.25,
              0,
              plane,
            )
            for (let k = 0; k < 12; k++) {
              const u = frac(rand(j * 74 + k) + 1.66 * t)
              const r = (1 + u * rand(j * 62 + k) * 0.34) * R
              const f = a - 2.66 * u
              p.set(cos(f) * r, trailY + R * (rand(6 * k + 24 * j) - 0.5) * u * 0.51, sin(f) * r)
                .applyQuaternion(plane)
                .add(o)
              const w = R * (0.004 + 0.009 * rand(13 * k))
              kite(
                fire,
                p.x,
                p.y,
                p.z,
                -w * 5 * sin(f),
                w * 2,
                w * 5 * cos(f),
                w,
                k % 6 ? yellow : blue,
                0.89 * sin(u * PI),
              )
            }
            arc(
              fire,
              o,
              R * 1.071,
              trailY,
              beta + 0.248,
              1.96,
              0.009 * R,
              spark,
              0.86,
              0.16,
              -a,
              0.04 * R,
              -0.19 * R,
              0.3,
              0,
              plane,
            )
            arc(
              fire,
              o,
              R * 0.84,
              0,
              beta + 0.28,
              1.39,
              0.024 * R,
              red,
              1,
              0.17,
              -beta - 0.3,
              0.09 * R,
              -0.38 * R,
              0.45,
              0,
              plane,
            )
            arc(
              fire,
              o,
              R * 0.71,
              0,
              beta + 0.43,
              1.15,
              0.017 * R,
              gold,
              0.86,
              0.13,
              -beta - 0.3,
              0.13 * R,
              -0.43 * R,
              0.2,
              0,
              plane,
            )
          }
        }

        // Intake. Gold filings stream up past the raised hand into the eye.
        if (t < 2.89) {
          const amp = rise * (1 - step(2.59, 2.89, t))
          const anchor = s.hero,
            hand = s.bones.RightHand
          glow(hand, 0.72, 0.7, amber, 0.8 * amp)
          // The hand winds in blue threads that become a hot rim as they touch the weapon.
          for (let j = 0; j < 3; j++) {
            const offset = (TAU * j) / 3
            for (let i = 0; i <= 32; i++) {
              const f = i / 32,
                r = (0.045 + ball * f * 0.82) * (1.1 - 0.37 * sin(f * PI))
              const a = offset + t * 9 - f * 4.46
              const w = (0.009 + ball * 0.034) * sin(f * PI)
              const path = p.copy(hand).lerp(o, f)
              fire.bar(
                i,
                path.x + r * cos(a),
                path.y + r * 0.19 * sin(a + t),
                path.z + r * sin(a),
                w * cos(a),
                w * 0.56,
                w * sin(a),
                j ? blue : white,
                amp,
                f,
                0,
              )
            }
          }
          for (let j = 0; j < 6; j++) {
            const f = frac(j * 0.3819 + t * 0.84),
              rr = (1 - f) * (0.87 + charge * 1.4) * rise + 0.07
            const al = sin(f * PI) * amp
            const pivot = pt.copy(anchor).lerp(o, f)
            arc(
              fire,
              pivot,
              rr,
              -0.9 * (1 - f),
              j * 8 + t * 7,
              3.43,
              0.23,
              j === 2 ? blue : red,
              al * 0.24,
              0.15,
              j,
              1.1 * (1 - f),
              0.32,
              0.35,
              3,
            )
            arc(
              fire,
              pivot,
              rr,
              -0.9 * (1 - f),
              j * 8 + t * 7,
              3.4,
              0.043 + 0.044 * charge,
              j === 2 ? blue : gold,
              al * 0.85,
              0.15,
              j,
              1.1 * (1 - f),
              0.32,
              0.35,
              1,
            )
            arc(
              fire,
              pivot,
              rr + 0.045,
              -0.92 * (1 - f),
              j * 8 + t * 7 - 0.3,
              3.9,
              0.009 + 0.012 * charge,
              amber,
              al,
              0.15,
              j,
              1.16 * (1 - f),
              0.35,
              0.62,
            )
          }
          for (let j = 0; j < 128; j++) {
            const f = frac(rand(j) + t * (0.51 + rand(j + 12) * 0.65)),
              ang = t * 3.4 + j * 2.39 + f * 3.1
            const al = amp * sin(PI * f),
              r = (0.47 + rand(2 * j) * 2.64) * (1 - f) + 0.16
            const y = anchor.y - 1.56 + f * (o.y - anchor.y + 1.56) + sin(j * 123) * r * 0.72
            const w = 0.006 + 0.016 * rand(j * 8)
            kite(
              fire,
              anchor.x + cos(ang) * r,
              y,
              anchor.z + sin(ang) * r,
              -sin(ang) * w * 4,
              w * 3,
              cos(ang) * w * 4,
              w,
              j % 7 ? gold : blue,
              al,
            )
          }
          if (amp > 0.01) {
            for (let j = 0; j < 4; j++) {
              const r = 0.8 + charge * 1.43
              arc(
                fire,
                anchor,
                r,
                -1.05,
                t * 5 + (j * PI) / 2,
                1.46,
                0.08,
                j % 2 ? amber : gold,
                amp * 0.64,
                0.1,
                j,
                0.27,
                0.24,
                0.6,
                1,
              )
            }
          }
        }
        // Broad wake from sampled blade positions. Each filament follows an earlier orbit.
        if (t > 2.68 && t < 3.91) {
          for (let j = 0; j < 14; j++) {
            const age = 0.24 + 0.48 * rand(j * 19)
            const start = max(2.72, t - age),
              stop = min(t, 3.24)
            if (stop <= start) continue
            for (let i = 0; i <= 42; i++) {
              const u = i / 42,
                tt = start + (stop - start) * u
              const j0 = tt * 60 - 158,
                tick = Math.floor(j0)
              const at = pt.copy(flight[tick]).lerp(flight[tick + 1], j0 - tick)
              const f = clamp((t - tt) / age)
              const a = tt * 37 + j * 2.4 - f * 3,
                z = sin(a),
                x = cos(a)
              const r = (0.19 + rand(j) * 2.11) * step(2.69, 2.88, tt) * (1 - f * 0.39)
              const w = (j % 4 ? 0.08 : 0.31) * sin(u * PI) * sqrt(1 - f)
              fire.bar(
                i,
                at.x + x * r * 0.58,
                at.y + z * r * 0.65,
                at.z + x * r * 0.81,
                0.58 * x * w,
                z * w,
                0.81 * x * w,
                j === 2 || j === 7 ? blue : j % 4 ? spark : amber,
                0.84 * (1 - f),
                u,
                j % 4 ? 0 : 1,
              )
            }
          }
        }
        // Shear rings left in space as the weapon passes. Their normals follow the throw.
        if (t > 2.8 && t < 3.62) {
          for (let j = 0; j < 3; j++) {
            const birth = 2.82 + j * 0.126,
              f = (t - birth) / 0.49
            if (f < 0 || f >= 1) continue
            const origin = h.at(birth).marks.blade!
            const opacity = step(0, 0.21, f) * (1 - step(0.21, 1, f))
            const radius = 0.53 + 3.38 * sqrt(f)
            for (let k = 0; k < 3; k++) {
              const angle = (k * TAU) / 3 + f * 3 + j * 1.5
              for (let m = 0; m < 2; m++) {
                for (let i = 0; i <= 24; i++) {
                  const u = i / 24,
                    a = angle - u * (m ? 1.16 : 1.75)
                  const x = cos(a),
                    y = sin(a)
                  const r = radius * (1 - 0.32 * u) + m * 0.23
                  const w = sin(u * PI) * (m ? 0.023 : 0.128) * (0.32 + 0.68 * u)
                  fire.bar(
                    i,
                    origin.x + r * x * 0.584 + u * 0.69,
                    origin.y + r * y,
                    origin.z + r * x * 0.812 - u * 0.5,
                    w * x * 0.584,
                    w * y,
                    w * x * 0.812,
                    m ? white : k === 1 ? blue : amber,
                    opacity,
                    u,
                    m ? 0 : 1,
                  )
                }
              }
            }
          }
        }
        const burst = (at: number, length: number, reach: number, base: Vec, n: number, scale: number) => {
          const f = (t - at) / length
          if (f < 0 || f > 1) return
          const al = pow(1 - f, 1.44)
          glow(base, reach * 1.26, reach * 0.94, spark, al * 0.57)
          glow(base, reach * 1.75, reach * 0.064, yellow, al * al)
          for (let i = 0; i < n; i++) {
            const a = i * 2.4 + at,
              lat = (rand(i * 9 + at) - 0.5) * 2.1
            const rad = (0.17 + 0.91 * rand(i * 18)) * (0.1 + 0.9 * sqrt(f)) * reach
            const sz = scale * (0.03 + rand(i) * 0.083) * (1 - f)
            const x = cos(a) * cos(lat),
              y = sin(lat),
              z = sin(a) * cos(lat)
            const l = (0.33 + rand(i * 32) * 2.85) * scale * (1 - f)
            kite(
              fire,
              base.x + rad * x,
              base.y + rad * y - 2 * f * f * scale,
              base.z + rad * z,
              x * l,
              y * l,
              z * l,
              sz,
              i % 9 === 0 ? blue : i % 3 ? spark : white,
              al,
            )
          }
          for (let j = 0; j < 3; j++) {
            arc(
              fire,
              base,
              reach * sqrt(f) * 0.86,
              0,
              4 * j + t * 3,
              4.1,
              0.27 * scale,
              j % 2 ? gold : amber,
              al,
              0.26,
              j * 3,
              0.5 * scale,
              0.5,
              0.7,
              1,
            )
          }
        }
        burst(h.release + 0.06, 0.31, 2.83, launch, 55, 0.42)
        burst(3.14, 0.87, 14.2, end, 190, 1.1)
        burst(6.46, 1.33, 22, end, 263, 1.84)
        // Intersecting scythes carve the vortex in staggered sweeps.
        const storm = impact * (1 - step(6.24, 6.48, t))
        if (storm > 0.001) {
          // Three syncopated cuts, each axis chosen across the throw vector.
          for (let j = 0; j < 3; j++) {
            const age = t - strikeTimes[j]
            if (age < 0 || age > 0.67) continue
            const u = age / 0.67,
              g = step(0, 0.145, u) * (1 - step(0.18, 0.98, u))
            const side = j % 2 ? -1 : 1,
              elev = 0.44 + j * 0.08
            const cutR = (0.66 + sqrt(u) * 0.59) * (12.4 + 2 * j)
            for (let k = 0; k < 4; k++) {
              const b = k ? fire : ink
              for (let i = 0; i <= 35; i++) {
                const f = i / 35,
                  x = (f - 0.5) * 2
                const lateral = x * cutR
                const z = 4.17 - 5.4 * x * x + u * 2.21
                const y = lateral * side * elev + (u - 0.23) * (3.47 - 7 * x * x) + k * k * 0.067
                const w = (1 - abs(x)) * (1 - u) * cutScales[k]
                b.bar(
                  i,
                  end.x + 0.582 * lateral - z * 0.813,
                  end.y + y,
                  end.z + 0.813 * lateral + 0.582 * z,
                  -0.58 * w * side * elev,
                  w,
                  -0.81 * w * side * elev,
                  k === 0 ? dark : k === 1 ? (j === 1 ? blue : amber) : k === 2 ? white : gold,
                  g,
                  f,
                  k === 1 ? 1 : 0,
                )
              }
            }
            for (let k = 0; k < 58; k++) {
              const x = rand(j * 76 + k) * 2 - 1
              const r = x * cutR,
                lat = rand(k * 67) * 2 - 1
              const y = r * side * elev + u * lat * 8
              const z = 4.17 - 5.4 * x * x + u * 1.15
              const w = 0.03 + 0.096 * rand(k * 33)
              kite(
                fire,
                end.x + 0.582 * r - z * 0.813,
                end.y + y,
                end.z + 0.813 * r + 0.582 * z,
                0.24 * x,
                0.9 * lat,
                0.24 * x,
                w,
                k % 3 ? gold : blue,
                g,
              )
            }
          }
          const radius = (8.9 + grind * 3.98) * (1 - 0.74 * inward)
          for (let j = 0; j < 10; j++) {
            const u = frac(t * (0.52 + 0.76 * rand(j)) + rand(j * 16)),
              q = sin(u * PI)
            const rr = radius * (0.32 + 0.56 * u + 0.23 * rand(j + 1))
            const A = storm * sqrt(q),
              angle = j * 2.4 + t * (4 + rand(j) * 4) + inward * 4
            const slope = (j % 2 ? 1 : -1) * (0.24 + 0.91 * rand(j * 7)),
              phase = j * 8.3
            const w = (0.27 + 0.81 * rand(j * 11)) * q
            const span = 3.94 * q + 0.47
            const y = (u - 0.38) * 3
            arc(ink, end, rr, y, angle, span, w * 1.68, dark, A * 0.88, slope, phase, -0.41, -1.4, 0.32)
            arc(
              fire,
              end,
              rr,
              y,
              angle,
              span,
              w * 2.9,
              j % 4 === 1 ? blue : red,
              A * 0.27,
              slope,
              phase,
              -0.41,
              -1.4,
              0.32,
              3,
            )
            arc(
              fire,
              end,
              rr,
              y,
              angle,
              span,
              w,
              j % 4 === 1 ? blue : amber,
              A * 0.96,
              slope,
              phase,
              -0.41,
              -1.4,
              0.32,
              1,
            )
            arc(
              fire,
              end,
              rr,
              y + w * 0.73,
              angle + 0.014,
              span + 0.23,
              w * 0.214,
              j % 4 === 1 ? white : yellow,
              A,
              slope,
              phase,
              -0.41,
              -1.4,
              0.32,
            )
            arc(
              fire,
              end,
              rr + 0.15,
              y - w,
              angle - 0.14,
              span + 0.61,
              w * 0.15,
              j % 4 === 1 ? blue : spark,
              A,
              slope,
              phase,
              -0.46,
              -1.62,
              0.47,
            )
          }
          // Suction lifts fragments in a hollow twisting column.
          for (let j = 0; j < 9; j++) {
            const f = frac(t * 0.52 + rand(j * 88)),
              rr = radius * (0.26 + f * f * (0.84 + rand(j) * 0.25))
            const a = t * 4.3 + j * 11
            const y = f * 17.8 - 4.8
            const al = sin(PI * f) * storm
            arc(
              fire,
              end,
              rr,
              y,
              a,
              3.65,
              0.58,
              j % 3 ? red : amber,
              al * 0.77,
              0.08,
              j * 11,
              4.1,
              -rr * 0.41,
              0.52,
              1,
            )
            arc(
              fire,
              end,
              rr + 0.19,
              y - 0.28,
              a - 0.14,
              4.12,
              0.087,
              gold,
              al,
              0.08,
              j * 11,
              4.2,
              -rr * 0.4,
              0.21,
            )
          }
        }
        // Ground wave, delaminating rings and scattered embers on the water.
        const water = pt.set(end.x, 0.13, end.z)
        if (t > 3.15 && t < 8.68) {
          for (let j = 0; j < 10; j++) {
            const f = frac((t - 3.15) * 0.57 + j * 0.1),
              a = step(3.15, 3.58, t) * sin(PI * f) * (1 - step(6.7, 8.68, t))
            const rr = 2 + f * 13
            arc(
              fire,
              water,
              rr,
              0,
              j * 12 + t * 1.33,
              2.45,
              0.35,
              j % 3 ? amber : blue,
              a * 0.48,
              0,
              0,
              0,
              -0.83,
              0.98,
              1,
            )
            arc(
              fire,
              water,
              rr + 0.41,
              0,
              j * 12 + t * 1.33,
              2.02,
              0.067,
              gold,
              a * 0.74,
              0,
              0,
              0,
              -0.85,
              0.99,
            )
          }
          // Broken ribbons of water and flying spray at the foot of the funnel.
          if (storm > 0.001)
            for (let i = 0; i < 20; i++) {
              const phase = rand(i + 18)
              const f = frac(phase + (t - 3.13) * 0.67),
                r = 4 + rand(i * 33) * 8 + sin(f * PI)
              const a = i * 2.4 + 3.1 * t,
                alpha = sin(PI * f) * storm
              const height = (1.9 + rand(i * 5) * 4) * sin(PI * f)
              arc(fire, water, r, height, a, 1.2, 0.26, blue, alpha * 0.47, 0.04, i, height, 1.8, 0.11, 1)
              arc(
                fire,
                water,
                r + 0.1,
                height,
                a,
                1.31,
                0.079,
                blue,
                alpha * 0.7,
                0.04,
                i,
                height,
                1.93,
                0.14,
              )
              for (let k = 0; k < 6; k++) {
                const angle = a - 0.75 * rand(k * 12 + i),
                  size = 0.033 + 0.044 * rand(k * 13 + i)
                const x = cos(angle),
                  z = sin(angle)
                kite(
                  fire,
                  end.x + r * x,
                  height * (0.48 + rand(k + i * 9)),
                  end.z + r * z,
                  -0.31 * z,
                  size * 3,
                  0.31 * x,
                  size,
                  k % 2 ? blue : white,
                  alpha * 0.84,
                )
              }
            }
          if (t < 8.52)
            for (let i = 0; i < 410; i++) {
              const u = frac(t * (0.27 + rand(i + 26) * 0.35) + rand(i * 11)),
                a = t * (1.68 + rand(i) * 2.55) + i * 2.4 + u * 2.6
              const r =
                (0.27 + rand(i * 3) * 0.72) * (6 + u * u * 10 + grind * 2) * (1 - 0.67 * inward + 1.1 * final)
              const y = 0.2 + u * (10 + rand(i + 22) * 10) + sin(a) * 1.47 - step(6.46, 9.1, t) * 10
              const alpha = step(3.18, 3.85, t) * (1 - step(6.64, 8.52, t)) * sin(u * PI)
              const size = 0.029 + rand(i * 23) * 0.089
              const l = (2 + rand(i) * 5) * size
              kite(
                i % 6 ? fire : ink,
                end.x + cos(a) * r,
                y,
                end.z + sin(a) * r,
                -sin(a) * l,
                l * (0.41 - final * 0.97),
                cos(a) * l,
                size,
                i % 6 ? (i % 9 ? gold : blue) : dark,
                alpha,
              )
            }
        }
        if (t >= 6.45 && t < 8.61) {
          const f = clamp((t - 6.45) / 2.57),
            A = step(6.45, 6.56, t) * (1 - step(6.57, 7.68, t))
          // Final vertical incision, splitting into filaments.
          glow(end, 3.8, 31, yellow, A * 0.52)
          glow(end, 11, 25, red, A * 0.38)
          if (A > 0)
            for (let j = 0; j < 15; j++) {
              const a = j * 2.399 + t * 5.3,
                radius = rand(j) * 4 * (0.33 + f)
              for (let i = 0; i <= 30; i++) {
                const v = i / 30,
                  x = cos(a + v * 5),
                  z = sin(a + v * 5)
                const r = radius * (1 + v * 2.8)
                const w = (0.14 + 0.93 * rand(58 * j)) * A * (1 - v * 0.72)
                fire.bar(
                  i,
                  end.x + x * r,
                  v * (23 + rand(j) * 15),
                  end.z + z * r,
                  w * x,
                  0,
                  w * z,
                  j % 4 ? amber : white,
                  A * (1 - v * v),
                  v,
                  1,
                )
              }
            }
          for (let j = 0; j < 12; j++) {
            const u = clamp(f * 1.63 - j * 0.032),
              rr = (13 + rand(j) * 7) * sqrt(u)
            const a = j * 2.4 + t * 1.41,
              al = sin(PI * pow(u, 0.5))
            arc(
              fire,
              end,
              rr,
              0,
              a,
              2.43,
              0.46,
              j % 4 ? spark : blue,
              al * 0.85,
              0.148 * sin(j * 13),
              j * 4,
              1.21,
              -2,
              0.62,
              1,
            )
            arc(
              fire,
              end,
              rr + 0.32,
              0.31,
              a,
              2.86,
              0.084,
              gold,
              al,
              0.148 * sin(j * 13),
              j * 4,
              1.19,
              -2,
              0.58,
            )
          }
        }
        // Ballistic showers trail off over the water.
        if (t > 6.48) {
          for (let i = 0; i < 218; i++) {
            const f = (t - 6.48 - 0.37 * rand(i + 2)) / (1.09 + 1.88 * rand(i * 3))
            if (f <= 0 || f > 1) continue
            const a = i * 2.398 + t * 0.087
            const dist = (3.21 + rand(i * 177) * 16.7) * (1 - pow(1 - f, 1.61)),
              x = cos(a),
              z = sin(a)
            const height = (7.9 + rand(i + 5) * 19) * sin(PI * f)
            const pos = pt.set(end.x + x * dist, height + 5 * (1 - f), end.z + z * dist)
            const w = (0.027 + 0.084 * rand(i * 642)) * (1 - 0.46 * f)
            const al = step(0, 0.16, f) * (1 - step(0.77, 1, f)) * (1 - step(9.22, 9.84, t))
            const v = 0.76 * cos(f * PI) - 0.13
            kite(
              fire,
              pos.x,
              pos.y,
              pos.z,
              x * (1 - f) * 0.74,
              v,
              z * (1 - f) * 0.74,
              w,
              i % 6 ? gold : blue,
              al,
            )
            if (i % 3 === 0) glow(pos, w * 7, w * 7, i % 6 ? amber : blue, al * 0.67)
          }
        }
        ink.finish()
        fire.finish()
      }
      return {
        object,
        update,
        dispose() {
          ink.dispose()
          fire.dispose()
          coreMat.dispose()
          coreGeo.dispose()
        },
      }
    },
  })
}
