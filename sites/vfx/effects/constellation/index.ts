import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import { attribute, uv, float, wgslFn, positionLocal, uniform, vec3, vec4 } from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [0.65, 0.21, 1]

const { sin, cos, PI, min, max } = Math,
  tau = 2 * PI
const clamp = (x: number) => min(1, max(0, x))
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const rise = (x: number) => 1 - (1 - clamp(x)) ** 3
const V = T.Vector3
type Vec = T.Vector3
const ice = new V(0.28, 1.5, 2.8),
  mint = new V(0.06, 1.35, 1.65),
  blue = new V(0.075, 0.23, 2.1)
const lilac = new V(0.68, 0.11, 1.52),
  rose = new V(2.1, 0.15, 0.56),
  gold = new V(2.4, 1.1, 0.24)
const core = new V(3.9, 3.1, 1.8),
  white = new V(3.4, 3.85, 4.5)
const up = new V(0, 1, 0)
const add = (p: Vec, d: Vec, f: number) => p.clone().addScaledVector(d, f)
const pol = (p: Vec, a: number, r: number, y = 0) => new V(p.x + cos(a) * r, p.y + y, p.z + sin(a) * r)
const hash = (k: number) => {
  const n = sin(k * 187.31 + 32.72) * 64577.148
  return n - Math.floor(n)
}
const radial = (a: number) => new V(cos(a), 0, sin(a))

// A single indexed surface for filaments, cut crystal facets, coronas and glints.
// uv encodes radial distance from the luminous axis, shared by strips and quads.
function makeInk() {
  const cap = 44000,
    geo = new T.BufferGeometry(),
    mat = new T.MeshBasicNodeMaterial()
  const xyz = new Float32Array(cap * 3),
    rgb = new Float32Array(cap * 3),
    tex = new Float32Array(cap * 2)
  const ix = new Uint32Array(cap * 4)
  const pos = new T.BufferAttribute(xyz, 3),
    tint = new T.BufferAttribute(rgb, 3),
    st = new T.BufferAttribute(tex, 2),
    ndx = new T.BufferAttribute(ix, 1)
  for (const attr of [pos, tint, st, ndx]) attr.setUsage(T.DynamicDrawUsage)
  geo.setAttribute('position', pos)
  geo.setAttribute('tint', tint)
  geo.setAttribute('uv', st)
  geo.setIndex(ndx)
  const f = float(1).sub(uv().length()).clamp(0, 1)
  mat.colorNode = attribute('tint', 'vec3').mul(f.mul(f))
  mat.blending = T.AdditiveBlending
  mat.side = T.DoubleSide
  mat.forceSinglePass = true
  mat.transparent = true
  mat.depthWrite = false
  mat.fog = false
  mat.toneMapped = false
  const mesh = new T.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = 10
  let n = 0,
    k = 0
  const v = (p: Vec, c: Vec, e: number, u = 0, w = 0) => {
    const j = n++
    xyz[j * 3] = p.x
    xyz[j * 3 + 1] = p.y
    xyz[j * 3 + 2] = p.z
    rgb[j * 3] = e * c.x
    rgb[j * 3 + 1] = e * c.y
    rgb[j * 3 + 2] = e * c.z
    tex[j * 2] = u
    tex[j * 2 + 1] = w
    return j
  }
  function quad(a: number, b: number, c: number, d: number) {
    ix[k++] = a
    ix[k++] = b
    ix[k++] = c
    ix[k++] = c
    ix[k++] = d
    ix[k++] = a
  }
  function facet(p: Vec, q: Vec, r: Vec, c: Vec, e: number) {
    ix[k++] = v(p, c, e)
    ix[k++] = v(q, c, e * 0.4)
    ix[k++] = v(r, c, e * 0.06)
  }
  const offset = new V(),
    leftCorner = new V(),
    rightCorner = new V(),
    lineSide = new V()
  function pair(p: Vec, dir: Vec, r: number, c: Vec, e: number, i: number) {
    const j = v(offset.copy(p).addScaledVector(dir, -r), c, e, -1)
    v(offset.copy(p).addScaledVector(dir, r), c, e, 1)
    if (i) quad(j - 2, j - 1, j + 1, j)
  }
  const right = new V(),
    vertical = new V(),
    sight = new V()
  function begin(cam: T.Camera) {
    n = k = 0
    right.setFromMatrixColumn(cam.matrixWorld, 0).normalize()
    vertical.setFromMatrixColumn(cam.matrixWorld, 1).normalize()
    sight.crossVectors(right, vertical).normalize()
  }
  function spot(p: Vec, r: number, c: Vec, e: number, aspect = 1) {
    if (e < 0.001 || r < 0.001) return
    const a = leftCorner.copy(p).addScaledVector(right, -r),
      b = rightCorner.copy(p).addScaledVector(right, r)
    const j = v(offset.copy(a).addScaledVector(vertical, -r * aspect), c, e, -1, -1)
    v(offset.copy(b).addScaledVector(vertical, -r * aspect), c, e, 1, -1)
    v(offset.copy(b).addScaledVector(vertical, r * aspect), c, e, 1, 1)
    v(offset.copy(a).addScaledVector(vertical, r * aspect), c, e, -1, 1)
    quad(j, j + 1, j + 2, j + 3)
  }
  function line(a: Vec, b: Vec, width: number, c: Vec, e: number, end = 0, taper = 0) {
    const side = lineSide.subVectors(b, a).cross(sight).normalize()
    pair(a, side, width, c, e, 0)
    pair(b, side, width * taper, c, e * end, 1)
  }
  function star(p: Vec, r: number, c: Vec, e: number, spin = 0) {
    spot(p, 2.5 * r, c, e * 0.36)
    spot(p, 0.48 * r, white, e * 1.8)
    for (let i = 0; i < 4; i++) {
      const a = (i * PI) / 2 + spin
      const d = add(add(p, right, r * cos(a)), vertical, r * sin(a))
      line(p, d, r * 0.108, c, e * 2, 0.3)
    }
  }
  function end() {
    geo.setDrawRange(0, Math.min(k, ix.length))
    for (const attr of [pos, tint, st, ndx]) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, attr === ndx ? k : n * attr.itemSize)
      attr.needsUpdate = true
    }
  }
  return {
    mesh,
    pair,
    line,
    star,
    spot,
    facet,
    sight,
    right,
    vertical,
    begin,
    end,
    dispose() {
      mat.dispose()
      geo.dispose()
    },
  }
}

// The large star has an opaque umbra, so that its silhouette survives the glare
// of the distant armillary. All coordinates are local to its moving shell.
function createSun() {
  const sunShader = wgslFn(`
 fn umbra(xy:vec2f,time:f32,weight:f32)->vec4f {
   let uv=xy*1.93;
   let r=length(uv);
   let a=atan2(uv.y,uv.x+0.00001);
   let storm=sin(a*8.+time*5.+sin(a*17.-time*7.))*0.015+sin(a*24.+time*3.)*.009;
   let limb=r-.899+storm;
   let solar=vec3f(1.68,.58,.068);
   let deep=vec3f(.007,.002,.029);
   let teal=vec3f(.02,.76,1.97);
   let rose=vec3f(1.42,.035,.31);
   let high=vec3f(2.9,1.76,.57);
   let rim=exp(-abs(limb)*65.);
   let inner=exp(-abs(limb)*11.);
   let flare=sin(a*29.+time*5.+sin(a*14.+time*3.)*1.87);
   var color=deep+mix(rose,teal,.5+.5*sin(2.*a+time))*(.13*pow(r,4.)+.11*inner);
   color+=high*rim+rose*inner*(.7+.32*flare);
   let spin=.09*sin(time*4.)+time*.37;
   let z=a+spin;
   let m=abs(vec2f(cos(z),sin(z))*r);
   let p=max(m.x,m.y);
   let q=min(m.x,m.y);
   let blade=p+q*5.67;
   let f=blade-.22*exp(-q*7.);
   let edge=f-1.42;
   let line=exp(-abs(edge)*16.);
   let d=abs(vec2f(cos(z+.785398),sin(z+.785398))*r);
   let small=max(d.x,d.y)+min(d.x,d.y)*6.;
   let ghost=1.-smoothstep(.83,.9,small);
   let alpha=1.-smoothstep(.89,1.31,r);
   let edgeMask=1.-smoothstep(1.35,1.48,f);
   let filigree=exp(-abs(r-.66)*117.)+exp(-abs(r-.61)*144.)*smoothstep(.2,.3,cos(8.*z));
   color+=solar*filigree*(.42+.24*sin(2.*a));
   color+=mix(rose,teal,.4+.4*sin(4.*z))*ghost;
   let facets=mix(vec3f(.53,.085,.009),high,smoothstep(-.03,.03,sin(4.*z)));
   color=mix(color,facets,edgeMask);
   color+=solar*line*1.42;
   color+=high*exp(-q*61.)*edgeMask;
   color+=high*exp(-r*6.)*2.3;
   color+=teal*max(0.,.6-r)*.86;
   return vec4f(color,weight*max(alpha,max(edgeMask,line*.72)));
 }`)
  const t = uniform(0),
    w = uniform(0)
  const shape = new T.SphereGeometry(1, 64, 32)
  const mat = new T.MeshBasicNodeMaterial()
  const col = sunShader(positionLocal.xy, t, w) as ReturnType<typeof vec4>
  mat.colorNode = col.rgb
  mat.opacityNode = col.a
  mat.transparent = true
  mat.depthWrite = false
  mat.toneMapped = false
  mat.fog = false
  const mesh = new T.Mesh(shape, mat)
  mesh.renderOrder = 11
  return {
    mesh,
    update(p: Vec, r: number, time: number, e: number, cam: T.Camera) {
      mesh.position.copy(p)
      mesh.quaternion.copy(cam.quaternion)
      mesh.scale.set(r, r, r * 0.47)
      mesh.visible = e > 0.01
      t.value = time
      w.value = e
    },
    dispose() {
      shape.dispose()
      mat.dispose()
    },
  }
}

// A refracting-looking wave of star foam. Its carrier surface starts as a dome
// and flattens as the pressure front spreads out across the sea.
function makeFoam(center: Vec) {
  const flow = wgslFn(`
 fn foam(p:vec3f,clock:f32,energy:f32)->vec3f {
    let r=length(p.xz);
    let a=atan2(p.z,p.x+.00001);
    let sweep=r*9.-clock*5.;
    let x=cos(a+sweep)*r;
    let z=sin(a+sweep)*r;
    var u=vec2f(x,z);
    var val=0.0;
    var scale=1.;
    for(var i=0; i<4; i++){
       let s=u*2.7+vec2f(.95,-.107)*clock;
       let j=floor(s);
       let v=smoothstep(vec2f(0.),vec2f(1.),fract(s));
       let k=dot(j,vec2f(17.,113.));
       let values=fract(sin(vec4f(k,k+17.,k+113.,k+130.))*15667.32);
       val+=mix(mix(values.x,values.y,v.x),mix(values.z,values.w,v.x),v.y)*scale;
       u=vec2f(u.x+u.y,u.y-u.x)*1.65;
       scale*=.51;
    }
    let swirl=sin(a*7.+sweep*1.83+val*2.77);
    let offset=sin(9.*a+clock*3.)*.03+sin(a*17.-clock)*.014;
    let edge=abs(p.y-.29+.13*(val-.82)+offset);
    let streakVal=sin(p.y*31.+swirl*.76+val*8.+clock*2.);
    let rim=exp(-edge*18.);
    let flashes=pow(max(0.,swirl),9.);
    let streaks=smoothstep(.56,.97,streakVal);
    let body=smoothstep(.44,1.61,val+.26*swirl);
    let shine=pow(body,3.);
    let cut=smoothstep(.03,.21,p.y);
    let bright=vec3f(.092,.98,2.15);
    let dark=vec3f(.08,.014,.54);
    let tip=vec3f(.24,1.66,2.15);
    let gas=mix(dark,bright,shine)*(.07+.39*body+.22*streaks);
    let light=vec3f(2.,.35,.19)*flashes*shine*(1.-rim);
    let foam=tip*rim*(.24+.62*shine+.57*streaks);
    return (gas+light+foam)*energy*cut;
 }`)
  const age = uniform(0),
    intensity = uniform(1)
  const shape = new T.SphereGeometry(1, 96, 24, 0, tau, 0, PI / 2)
  const material = new T.MeshBasicNodeMaterial()
  material.colorNode = flow(positionLocal, age, intensity) as ReturnType<typeof vec3>
  material.transparent = true
  material.side = T.DoubleSide
  material.forceSinglePass = true
  material.depthWrite = false
  material.fog = false
  material.toneMapped = false
  material.blending = T.AdditiveBlending
  const mesh = new T.Mesh(shape, material)
  mesh.position.copy(center)
  mesh.renderOrder = 9
  return {
    mesh,
    update(t: number) {
      mesh.visible = t > 0 && t < 2.12
      if (!mesh.visible) return
      age.value = t
      const radius = 30 * rise(t / 1.14)
      const h = 0.26 + sin(PI * clamp(t / 1.03)) ** 0.97 * 13.6
      mesh.scale.set(radius, h, radius)
      intensity.value = (0.42 + 0.19 * (1 - smooth(t / 1.13))) * (1 - smooth((t - 1.26) / 0.86))
    },
    dispose() {
      shape.dispose()
      material.dispose()
    },
  }
}
export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group(),
        ink = makeInk()
      const sun = createSun()
      object.add(ink.mesh, sun.mesh)
      const { line, star, spot, pair, facet, sight, right, vertical } = ink
      const ground = (h.at(4.1).marks.center ?? new V(24.4, 0, -20.7)).clone()
      ground.y = 0.12
      const gate = ground.clone().add(new V(-10.6, 18.9, 6.7))
      const splash = ground.clone().add(new V(-3, 0, 3))
      const foam = makeFoam(splash)
      object.add(foam.mesh)
      const arm = h.at(h.release).bones.RightHand.clone()
      const rightGate = new V(0.96, 0.17, 0.1).normalize()
      const across = new V(-0.13, 0.176, 0.986).normalize()
      const flatX = new V(1, 0, 0),
        flatZ = new V(0, 0, 1)
      const onCircle = (p: Vec, r: number, a: number, X = rightGate, Z = across) =>
        add(add(p, X, r * cos(a)), Z, r * sin(a))
      const arcPoint = new V(),
        arcDir = new V(),
        threadSide = new V()
      function arc(
        p: Vec,
        r: number,
        w: number,
        c: Vec,
        e: number,
        a = 0,
        sweep = tau,
        X = flatX,
        Z = flatZ,
        fade = false,
      ) {
        if (e < 0.001 || r <= 0.01) return
        const N = Math.ceil(16 * sweep) + 1
        for (let j = 0; j <= N; j++) {
          const u = j / N,
            ang = a + sweep * u
          const dir = arcDir.copy(X).multiplyScalar(cos(ang)).addScaledVector(Z, sin(ang))
          const edge = fade ? sin(PI * u) : 1
          pair(arcPoint.copy(p).addScaledVector(dir, r), dir, w * (0.18 + 0.82 * edge), c, e * edge, j)
        }
      }
      // A path is evaluated once, then edged in plasma and recut in a hotter colour.
      function thread(path: Vec[], w: number, c: Vec, e: number, taper = 1) {
        if (e < 0.001) return
        const N = path.length - 1
        for (let i = 0; i <= N; i++) {
          const a = path[max(i - 1, 0)],
            b = path[min(i + 1, N)]
          const side = threadSide.subVectors(b, a).cross(sight).normalize()
          const u = 1 - i / N
          pair(path[i], side, w * (1 - taper + taper * u), c, e * (0.13 + 0.87 * u), i)
        }
      }
      function orbit(t: number) {
        const v = rise((t - 0.39) / 0.86),
          close = smooth((t - 3.58) / 0.48)
        const amp = v * (1 - close)
        if (amp < 0.01) return
        const r = (0.08 + 0.92 * v) * (1 - 0.83 * close) * (11.45 + 0.42 * sin(t * 4))
        const winding = t * 0.67 + t * t * 0.065
        const ring = (rr: number, w: number, c: Vec, e: number, a = 0, l = tau, soft = false) =>
          arc(gate, r * rr, w, c, e * amp, a, l, rightGate, across, soft)
        // Astral chart with an ivory broken limb, twin latitude lines and twelve diamonds.
        ring(0.87, 2.1, blue, 0.46)
        ring(0.98, 0.21, ice, 1.96)
        ring(0.935, 0.117, ice, 1.14)
        ring(0.41, 0.68, lilac, 0.68)
        ring(0.39, 0.095, core, 1.4)
        for (let i = 0; i < 12; i++) {
          const a = (i * PI) / 6 - winding * 0.28
          ring(1.075, 0.156, gold, 1.97, a + 0.068, 0.39)
          const p = onCircle(gate, r * 1.075, a),
            s = i % 3 === 0 ? 1.45 : 0.72
          const l = onCircle(gate, r * 1.075, a - 0.041 * s),
            q = onCircle(gate, r * 1.075, a + 0.041 * s)
          const v = onCircle(gate, r * 1.075 + s * 1.3, a),
            b = onCircle(gate, r * 1.075 - s * 1.3, a)
          facet(l, v, b, gold, 1.1 * amp)
          facet(q, v, b, ice, 1.4 * amp)
          star(p, s * 0.78, core, amp, t * 0.36)
          for (let j = 1; j < 5; j++) {
            const angle = a + (PI / 30) * j
            const p = onCircle(gate, 1.035 * r, angle)
            line(p, add(p, up, j % 2 === 0 ? 0.4 : 0.88), 0.075, ice, amp * 1.8, 0.6, 0.7)
          }
        }
        for (let i = 0; i < 6; i++) {
          const a = (i * PI) / 3 + winding
          ring(0.79, 0.24, i % 2 ? ice : lilac, 1.75, a, 1.02, true)
          ring(1.26, 0.19, ice, 0.94, -a, 0.74, true)
          ring(0.66, 0.095, core, 1.8, -a, 0.46, true)
          const P: Vec[] = []
          for (let j = 0; j <= 40; j++) {
            const u = j / 40
            P.push(onCircle(add(gate, up, -1.75 * (1 - u)), r * (0.11 + 0.8 * u), a + 3.6 * u))
          }
          thread(P, 0.85, i % 2 ? lilac : blue, 0.63, 0.1)
          thread(P, 0.15, i % 2 ? ice : gold, 1.27, 0.12)
        }
        for (let i = 0; i < 220; i++) {
          const u = hash(i),
            angle = hash(i + 1645) * tau + winding * (u + 0.3)
          const p = onCircle(add(gate, up, (hash(i + 12) - 0.55) * 3), r * (0.14 + u * 1.23), angle)
          spot(p, 0.095 + 0.205 * hash(i + 77), i % 4 ? ice : gold, amp * (1.6 + 1.3 * sin(6 * t + i)))
        }
        spot(gate, r * 1.45, blue, 0.37 * amp, 0.53)
      }
      function cast(t: number) {
        if (t > 3.94) return
        const hero = h.at(t)
        const flare = rise(t / 0.16) * (1 - smooth((t - 0.86) / 1.94))
        const hand = hero.bones.RightHand
        const pulse = 1 + 0.3 * sin(t * 15)
        star(hand, 0.58 * pulse, gold, flare * 0.68, 0.4 * t)
        spot(hand, 1.25, rose, 0.17 * flare)
        if (flare > 0.001) {
          for (let j = 0; j < 3; j++) {
            const a = PI * j * 0.67 + 4.67 * t
            const P: Vec[] = []
            for (let k = 0; k <= 22; k++) {
              const u = k / 22,
                y = (0.32 + 0.21 * j) * (1 - u)
              P.push(
                pol(
                  hand,
                  a - 3.85 * u,
                  (0.89 + 0.245 * j) * flare * (1 - 0.54 * u),
                  y - 0.46 + sin(PI * u) * 0.47,
                ),
              )
            }
            thread(P, 0.064, j === 1 ? core : ice, flare * 1.01, 0.93)
            thread(P, 0.31, j === 1 ? rose : blue, flare * 0.48, 0.91)
            star(P[0], 0.19, j === 1 ? gold : ice, flare, 0.42)
          }
          const axis = add(right, up, 0.41).normalize()
          arc(hand, 0.72 * flare, 0.05, gold, flare * 1.31, 0, tau, axis, vertical)
          for (let j = 0; j < 25; j++) {
            const u = (hash(j) + t * 0.94) % 1
            const center = pol(
              hero.hero,
              j * 2.4 + t * 1.2,
              flare * (0.74 + hash(j + 62) * 1.3),
              u * 3.56 + 0.1,
            )
            const tint = j % 2 ? gold : mint
            line(center, add(center, up, -0.28 - u * 0.32), 0.028, tint, sin(PI * u) * flare * 1.89)
            spot(center, 0.086, tint, sin(PI * u) * flare * 1.54)
          }
        }

        for (let i = 0; i < 3; i++) {
          const u = clamp((t - 0.1 * i) / 1.52)
          const cen = hero.hero.clone()
          cen.y = 0.1
          const r = (1 - (1 - u) ** 2) * (2.2 + i * 1.75)
          arc(cen, r, 0.16, i === 1 ? gold : ice, 2 * sin(PI * u))
          arc(cen, r, 0.6, blue, 0.71 * sin(PI * u))
        }
        const sel = (u: number, i: number) => {
          const p = arm.clone().lerp(gate, u)
          const bend = i === 0 ? -1 : i === 1 ? 1 : -0.82
          p.y += 4.8 * sin(PI * u)
          p.x += sin(u * PI) * (bend * 5.2)
          p.z += sin(u * PI) * (bend * 7)
          return p
        }
        for (let i = 0; i < 3; i++) {
          const u = (t - h.release - 0.065 * i) / 0.61
          if (u <= 0 || u > 2.08) continue
          const a = clamp(u),
            head = sel(a, i)
          const P: Vec[] = [],
            edge: Vec[] = []
          for (let j = 0; j <= 36; j++) {
            const progress = a - ((a - clamp(u - 0.93)) * j) / 36
            const q = sel(progress, i)
            P.push(q)
            const dist = sin(PI * progress)
            edge.push(
              pol(q, progress * 17 + i + t * 3, dist * 1.22, dist * sin(progress * 17 + i + t * 3) * 1.16),
            )
          }
          const e = 1 - smooth((u - 0.91) / 0.925)
          thread(edge, 0.111, i === 0 ? ice : core, 1.23 * e, 0.64)
          thread(P, 0.62, i === 1 ? lilac : blue, 0.77 * e, 0.69)
          thread(P, 0.135, i === 0 ? core : ice, 1.91 * e, 0.85)
          star(head, 0.59 + i * 0.25, i === 0 ? gold : ice, e * 0.93, 0.32)
          for (let j = 0; j < 50; j++) {
            const k = hash(i * 87 + j),
              age = u - k
            if (age <= 0 || age > 0.85) continue
            const q = sel(k, i)
            const p = pol(q, hash(j) * tau, age * (1 + hash(j + 44) * 3), -3.5 * age * age)
            spot(p, 0.07 + hash(i + j) * 0.134, j % 3 ? ice : gold, (1 - age / 0.85) * 2)
          }
        }
      }
      // Meteor tracks pitch steeply as they approach the water.
      function comet(
        t: number,
        i: number,
        hit: number,
        travel: number,
        r: number,
        dest: Vec,
        start: Vec,
        bend: Vec,
        hue: Vec,
        shell: Vec,
      ) {
        const phase = 1 + (t - hit) / travel
        if (phase < 0 || phase > 1.56) return
        const where = (u: number) => {
          const p = start.clone().lerp(dest, u)
          p.y += start.y * 0.55 * u * (1 - u)
          return p.addScaledVector(bend, 4 * u * (1 - u))
        }
        const b = min(phase, 1),
          a = max(phase - 0.59, 0),
          p = where(b),
          tail: Vec[] = []
        const fade = 1 - smooth((phase - 0.98) / 0.54),
          amp = rise(phase * 7) * fade
        const size = r * (0.63 + 0.37 * b)
        for (let j = 0; j <= 19; j++) tail.push(where(b - ((b - a) * j) / 19))
        thread(tail, size * 2.7, shell, amp * 0.76, 0.87)
        thread(tail, size * 0.95, hue, amp * 0.98, 0.75)
        thread(tail, size * 0.39, white, amp * 1.76, 0.91)
        for (let s = 0; s < 2; s++) {
          const twisted: Vec[] = []
          for (let j = 0; j < 20; j++) {
            const a = j / 19,
              v = s * PI + 8 * a + t * 10 + i
            twisted.push(pol(tail[j], v, size * (0.25 + a * 1.2), 0.15 * sin(v)))
          }
          thread(twisted, size * 0.15, s === 0 ? core : hue, amp * 1.17, 0.4)
        }
        // A cut-glass nose and splinters revolve about each meteor's velocity.
        const dir = where(max(0.02, b))
          .sub(where(max(0, b - 0.02)))
          .normalize()
        const side = dir.clone().cross(sight).normalize()
        const edge = add(p, dir, 0.75 * size)
        const hub = add(p, dir, -0.24 * size)
        const aft = add(p, dir, -1.31 * size)
        const left = add(hub, side, 0.55 * size),
          right = add(hub, side, -0.55 * size)
        facet(edge, left, aft, hue, amp)
        facet(edge, right, aft, core, amp * 0.77)
        line(left, edge, 0.12 * size, core, 2 * amp, 0.74, 0.62)
        line(right, edge, 0.12 * size, core, 2 * amp, 0.74, 0.62)
        for (let k = 0; k < 4; k++) {
          const angle = i + PI * k * 0.5 - t * 6.2
          const frag = pol(p, angle, size * (0.93 + 0.26 * sin(10 * t + i)), -size * cos(t * 7 + i))
          const start = add(frag, dir, -size * (1.6 + hash(k + i) * 2))
          line(frag, start, 0.099 * size, k % 2 ? core : hue, 1.8 * amp)
          spot(frag, size * 0.29, k % 2 ? gold : hue, amp * 1.32)
        }
        spot(p, size * 5.6, shell, amp * 0.64)
        star(p, size * 1.36, hue, amp * 1.12, i + t * 0.76)
        // tiny streaks, decoupled from the moving head
        for (let j = 0; j < 28; j++) {
          const q = hash(i * 32 + j),
            age = phase - q
          if (age < 0 || age > 0.49) continue
          const k = hash(i + j + 684),
            x = pol(where(q), 113 * k, age * (2 + 9 * k) * r, -age * age * 3.2)
          const brightness = 2.4 * (1 - age / 0.49)
          if (j % 5) spot(x, (0.12 + 0.42 * k) * size, j % 2 ? hue : core, brightness)
          else line(x, x.clone().lerp(p, 0.062), 0.11 * size, core, brightness)
        }
      }
      // Crest petals divide as they rise. The veined upper lips briefly catch the
      // light of the falling star, then peel outward under gravity.
      function petals(center: Vec, t: number, r: number, c: Vec, big = false) {
        const n = big ? 31 : 12,
          dur = big ? 1.13 : 0.55
        if (t < 0 || t > dur) return
        for (let i = 0; i < n; i++) {
          const u = clamp(t / dur / (0.65 + 0.35 * hash(i + 365)))
          const a = (i * tau) / n + 0.24 * hash(i + 94)
          const v = rise(u),
            lift = sin(PI * u ** 0.72)
          const radius = r * (1.2 + hash(i + 21) * 1.66)
          const height = r * (1.35 + hash(i + 137) ** 1.4 * 4.88)
          const h = height * lift
          if (h < 0.07) continue
          const root = pol(center, a, r * 0.32 * v)
          const q = pol(center, a, radius * v, h)
          const rim = pol(center, a, radius * v * 0.94, h * 1.23)
          const b = pol(center, a + 0.2, radius * v * 0.87, h * 0.51)
          const tr = radial(a + 1.57).multiplyScalar(0.49 * r * lift)
          const left = add(b, tr, -1),
            right = add(b, tr, 0.86)
          const tint = i % 4 === 1 ? core : c
          const strength = (1 - u) ** 0.74 * (big ? 0.69 : 1)
          facet(q, right, root, tint, strength * 0.54)
          facet(q, left, root, blue, strength * 0.57)
          line(q, rim, r * 0.11, tint, strength * 1.26)
          line(q, left, r * 0.096, tint, strength * 1.15, 0.28, 0.25)
          line(q, right, r * 0.092, tint, strength * 1.36, 0.28, 0.31)
          line(right, root, r * 0.089, ice, strength, 0.52, 0.39)
          spot(rim, r * 0.14, core, strength * 2)
        }
      }
      function burst(t: number, i: number, center: Vec, r: number, hue: Vec, shell: Vec) {
        if (t < -0.24 || t > 1.04) return
        const u = clamp((t + 0.24) / 0.25)
        spot(center, r * (3 + u * 3), shell, 0.37 * u * (1 - smooth(t * 2)), 0.28)
        if (t < 0) {
          arc(center, r * (1.91 - 1.5 * u), 0.18, hue, u * 1.2)
          return
        }
        petals(center, t, r, hue)
        const e = 1 - smooth(t / 0.38)
        spot(center, r * 4.6, hue, e * 0.91, 0.72)
        spot(center, r * 10, hue, 0.65 * e, 0.12)
        star(add(center, up, 0.8 * r), r * (1 + 1.74 * e), core, e * 0.69)
        for (let j = 0; j < 2; j++) {
          const a = t - j * 0.11
          if (a < 0) continue
          const w = r * (0.38 + rise(a / 0.88) * (6.34 - j))
          arc(center, w, (j ? 0.1 : 0.21) * r, hue, 2.7 * (1 - smooth(a / 0.88)))
          arc(center, w - 0.17, 0.72 * r, shell, 0.86 * (1 - smooth(a / 0.63)))
        }
        for (let j = 0; j < 21; j++) {
          const k = i * 21 + j
          const angle = hash(k + 200) * tau,
            dur = 0.4 + 0.58 * hash(k),
            progress = t / dur
          if (progress > 1) continue
          const height = (1 + hash(k + 70) ** 2 * 7) * r
          const radius = r * (1.3 + hash(k + 390) * 5.42)
          const path = (f: number) => pol(center, angle, f * radius, height * 4 * f * (1 - f))
          const a = path(progress),
            v = 1 - smooth(progress)
          const P: Vec[] = []
          for (let s = 0; s <= 7; s++) P.push(path(max(0, progress - s * 0.035)))
          thread(P, r * (0.22 + 0.19 * v), j % 3 ? hue : core, 1.6 * v, 0.98)
          spot(a, 0.31 * r, j % 3 ? hue : gold, 1.9 * v)
        }
      }
      function barrage(t: number) {
        for (let i = 0; i < 26; i++) {
          const large = i % 5 === 0
          const hit = 1.51 + Math.floor(i / 5) * 0.399 + (i % 5) * 0.071 + hash(i + 11) * 0.123
          const travel = 0.72 + hash(i + 77) * 0.29
          const angle = i * 2.399 + hash(i) * 0.91
          const target = pol(ground, angle, 7 + hash(i + 5) * 15 + 0.29 * i)
          const start = onCircle(
            gate,
            (5.5 + hash(i + 190) * 6.01) * rise((hit - travel - 0.32) / 0.83),
            angle - 1.07,
          )
          const bend = radial(angle - 1.58).multiplyScalar(3 + hash(i) * 5)
          const radius = large ? 1.12 : 0.55 + 0.28 * hash(i + 103)
          const hue = i % 5 === 0 ? gold : i % 3 === 1 ? new V(1.54, 0.56, 2.17) : ice
          const shell = i % 5 === 0 ? rose : i % 3 === 1 ? lilac : blue
          comet(t, i, hit, travel, radius, target, start, bend, hue, shell)
          burst(t - hit, i, target, radius, hue, shell)
        }
      }
      function lodestar(t: number) {
        if (t < 0.42 || t > 4.44) return
        const charge = smooth((t - 0.42) / 0.62)
        const swell = smooth((t - 2.38) / 1.02)
        const punch = smooth((t - 3.47) / 0.24)
        const e = charge * (1 - smooth((t - 4.1) / 0.18))
        const r = charge * (1.38 + 3.69 * swell - 0.37 * punch + 0.18 * sin(t * 8))
        const progress = clamp((t - 3.59) / 0.51)
        const where = (t: number) => {
          const f = clamp((t - 3.59) / 0.51)
          const p = gate.clone().lerp(splash, f ** 2)
          p.y += sin(PI * f) * 1.1 - 2.33 * swell
          p.y += f ** 2 * 2.33
          return p
        }
        const p = where(t)
        spot(p, 2.49 * r, lilac, e * 0.49)
        spot(p, 1.88 * r, rose, e * 0.35)
        const spin = -t * 0.37 - 0.09 * sin(t * 4)
        sun.update(p, r * 1.83, t, e, h.camera)
        for (let i = 0; i < 4; i++) {
          const theta = (PI / 2) * i + spin
          const d = onCircle(p, r * 1.53, theta, right, vertical)
          line(p, d, r * 0.084, core, e * 1.22, 0.5, 0.02)
          star(d, r * 0.19, gold, e * 0.77, spin)
        }
        spot(p, r * 3.34, core, e * 0.14, 0.049)
        if (swell > 0) {
          const plane = right
            .clone()
            .multiplyScalar(cos(t * 1.55))
            .addScaledVector(sight, sin(t * 1.55))
          const axis = vertical.clone().multiplyScalar(0.94).addScaledVector(right, 0.342)
          arc(p, r * 1.44, 0.14, core, e * 1.6 * swell, 0, tau, right, vertical)
          arc(p, r * 1.55, 0.09, gold, e * 1.4 * swell, 0, tau, right, vertical)
          arc(p, r * 1.75, 0.24, ice, e * 1.64 * swell, 0, tau, plane, axis)
          const inhale = 1 - smooth((t - 3.75) / 0.29)
          for (let j = 0; j < 72; j++) {
            const angle = j * 2.4
            const u = (hash(j) + t * 0.65) % 1
            const q = pol(p, angle, 2 + (1 - u) * 13, 10 * cos(32.21 * j) * (1 - u))
            const k = sin(PI * u) * inhale * swell
            line(q, q.clone().lerp(p, -0.29), 0.067, core, k * 2.5)
            spot(q, 0.2, ice, k * 2.8)
          }
        }
        if (progress > 0) {
          for (let i = 0; i < 12; i++) {
            const P: Vec[] = []
            for (let j = 0; j <= 22; j++) {
              const u = j / 22,
                pos = where(t - 0.47 * u)
              P.push(pol(pos, (PI * i) / 6 - u * 1.78 + t * 4.2, progress * (2.4 + 6 * u)))
            }
            thread(P, r * 0.33, i % 2 ? rose : blue, e)
            thread(P, 0.26, i % 2 ? gold : ice, e * 1.68, 0.3)
          }
        }
      }
      function aftermath(t: number) {
        if (t < 0) return
        const fade = 1 - smooth((t - 1.28) / 0.84)
        const hot = 1 - smooth(t / 0.56),
          cold = 1 - smooth(t / 1.4)
        const p = add(splash, up, 2.5)
        const pop = rise(t / 0.13)
        spot(p, 23 * pop, rose, 0.52 * hot)
        spot(p, 10 * pop, core, 0.88 * hot)
        spot(p, 34 * pop, ice, hot * 0.7, 0.065)
        spot(p, 2.25 * pop, core, hot * 1.18, 10.4)
        petals(splash, t, 3.65, ice, true)
        // expanding striated pressure front
        for (let i = 0; i < 5; i++) {
          const age = t - 0.12 * i
          if (age < 0) continue
          const radius = (33 - i * 3.5) * rise(age / 1.52)
          const c = i % 2 ? gold : ice,
            shell = i % 2 ? rose : blue
          const power = fade * (1 - smooth((age - 0.6) / 1.55))
          const cen = add(splash, up, 0.24 + sin(age * 5) * 0.24)
          arc(cen, radius, 0.32 - i * 0.05, c, power * 1.39)
          arc(cen, radius - 1.13, 0.16, c, power * 0.91)
          arc(cen, radius - 1.01, 1.91, shell, power * 0.37)
          for (let j = 0; j < 6; j++) {
            const a = (j * PI) / 3 + i * 0.534 + t * 0.53
            const P: Vec[] = []
            for (let k = 0; k <= 17; k++) {
              const u = k / 17
              P.push(
                pol(
                  cen,
                  a + u * 0.86,
                  (1 - 0.09 * u) * radius,
                  sin(u * PI) * (0.51 + 1.87 * hash(i * 6 + j)) * cold,
                ),
              )
            }
            thread(P, 0.34, c, power * 1.46)
          }
        }
        // ballistic crown of curved sparks and heavy shards
        for (let i = 0; i < 146; i++) {
          const a = i * 2.399963
          const dur = 0.79 + 1.25 * hash(i + 541),
            u = (t / dur) ** 0.84
          if (u > 1) continue
          const h = (i % 3 === 1 ? 4.6 : 10.53) + hash(i + 414) ** 2 * 17.23
          const r = 6 + hash(i + 275) * 27
          const c = i % 3 === 1 ? core : i % 3 === 0 ? ice : gold
          const pos = (u: number) =>
            pol(splash, a + u * 0.46, r * (0.29 * u + 0.71 * rise(u)), h * 4 * u * (1 - u))
          const q = pos(u),
            power = fade * (1 - smooth((u - 0.34) / 0.67))
          if (i < 45) {
            const points: Vec[] = []
            for (let k = 0; k <= 13; k++) points.push(pos(max(0, u - 0.021 * k)))
            thread(points, i % 2 ? 0.42 : 0.25, c, power * 1.87)
            thread(points, i % 2 ? 1.74 : 0.7, i % 2 ? blue : rose, power * 0.62)
            if (i % 2 === 0) star(q, 0.78, c, power * 1.64, a + 2 * t)
          } else {
            line(q, pos(max(0, u - 0.046)), 0.14, c, power * 2.1)
            spot(q, 0.43, c, power * 2)
          }
        }
        for (let i = 0; i < 380; i++) {
          const a = i * 2.399 + t * (hash(i) - 0.5)
          const life = 1.1 + 1.25 * hash(i + 162),
            u = t / life
          if (u >= 1) continue
          const r = hash(i + 73) * 34 * rise(u)
          const w = 0.09 + hash(i + 285) ** 3 * 0.39
          const height = (0.19 + hash(i + 6) ** 3 * 13.38) * sin(u * PI)
          const q = pol(splash, a, r, height)
          const v = fade * (1.46 + 0.82 * sin(i + 12 * t)) * (1 - smooth((u - 0.83) / 0.17))
          if (i % 13 === 0) star(q, w * 2.91, i % 2 ? ice : core, v)
          else spot(q, w, i % 3 ? ice : gold, v)
        }
      }
      return {
        object,
        update({ time }: Frame) {
          ink.begin(h.camera)
          sun.mesh.visible = false
          cast(time)
          orbit(time)
          barrage(time)
          lodestar(time)
          aftermath(time - 4.1)
          foam.update(time - 4.1)
          ink.end()
        },
        dispose() {
          ink.dispose()
          sun.dispose()
          foam.dispose()
        },
      }
    },
  })
}
