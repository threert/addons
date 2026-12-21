import * as T from 'three/webgpu'
import { attribute, normalWorld, positionLocal, positionView, wgslFn } from 'three/tsl'
import type { Frame } from '../../stage/cast.ts'
import { bindings, clamp, mix, TAU, transparent } from './data.ts'
import type { Bank } from './data.ts'
import type { Motion } from './motion.ts'

const strike = wgslFn<T.Node[]>(`
fn bladeStrike(uv:vec4f,light:vec3f)->vec4f{
  let p=uv.xy;
  let r=dot(p,p);
  var energy=0.;
  if(uv.z<.5){energy=(exp2(-r*9.)+exp2(-r*69.)*3.4)*saturate(1.-r);}
  else if(uv.z<1.5){energy=exp2(-p.y*p.y*9.)*saturate(1.-p.x*p.x);}
  else{energy=saturate(1.-abs(p.y)*2.3)*(.31+.69*exp2(-p.y*p.y*48.));}
  return vec4f(light*energy,0.);
}`)
const silt = wgslFn<T.Node[]>(`
fn bladeTalus(uv:vec4f,scene:f32,depth:f32)->vec4f{
  let age=uv.z;
  let q=uv.xy;
  let p=q*2.79+uv.w+vec2f(.21,-.39)*age;
  let n=talusNoise(p);
  let k=vec2f(p.x*.81-p.y*.59,p.x*.59+p.y*.81);
  let m=talusNoise(k*2.18+n+age*.73);
  let h=talusNoise(p*5.1+m-.37*age);
  let field=.53*n+.32*m+.15*h;
  let shape=saturate(1.-dot(q,q));
  var a=smoothstep(.01,.29,shape)*smoothstep(.01,.11,age)*(1.-smoothstep(.21,.98,age));
  a*=smoothstep(.16,.76,field+shape*.41-.22*age)*shape;
  a*=saturate((scene-depth)*1.45)*smoothstep(.65,3.1,depth)*.57;
  let color=vec3f(.139,.151,.17)*(.52+.67*field+.31*q.y);
  return vec4f(color*a,a);
}
fn talusHash(at:vec2f)->f32{
  let p=fract(vec3f(at,7.3)*.3183099+.1)*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn talusNoise(at:vec2f)->f32{
  let i=floor(at);
  let q=fract(at);
  let f=q*q*(3.-2.*q);
  return mix(mix(talusHash(i),talusHash(i+vec2f(1.,0.)),f.x),
    mix(talusHash(i+vec2f(0.,1.)),talusHash(i+1.),f.x),f.y);
}`)

function quads(root: T.Group, n: number, dust: boolean, depth: T.Node) {
  const geo = new T.BufferGeometry(),
    indices: number[] = []
  const buffer = new T.InterleavedBuffer(new Float32Array(n * 4 * 10), 10)
  buffer.setUsage(T.DynamicDrawUsage)
  geo.setAttribute('position', new T.InterleavedBufferAttribute(buffer, 3, 0))
  geo.setAttribute('style', new T.InterleavedBufferAttribute(buffer, 4, 3))
  geo.setAttribute('light', new T.InterleavedBufferAttribute(buffer, 3, 7))
  for (let i = 0; i < n * 4; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
  geo.setIndex(indices)
  const mat = transparent(dust ? 'Talus dust' : 'Strike front')
  mat.fragmentNode = dust
    ? silt(attribute('style', 'vec4'), depth, positionView.z.negate())
    : strike(attribute('style', 'vec4'), attribute('light', 'vec3'))
  const mesh = new T.Mesh(geo, mat)
  mesh.name = mat.name
  mesh.layers.set(2)
  mesh.frustumCulled = false
  mesh.renderOrder = dust ? 2994 : 3007
  root.add(mesh)
  const d = buffer.array
  let count = 0
  function quad(p: T.Vector3, x: T.Vector3, y: T.Vector3, mode: number, seed: number, c?: T.Vector3) {
    if (count >= n) return
    let i = count++ * 40
    for (let j = 0; j < 4; j++) {
      const a = j === 0 || j === 3 ? -1 : 1,
        b = j < 2 ? -1 : 1
      d[i++] = p.x + a * x.x + b * y.x
      d[i++] = p.y + a * x.y + b * y.y
      d[i++] = p.z + a * x.z + b * y.z
      d[i++] = a
      d[i++] = b
      d[i++] = mode
      d[i++] = seed
      d[i++] = c?.x ?? 0
      d[i++] = c?.y ?? 0
      d[i++] = c?.z ?? 0
    }
  }
  return {
    quad,
    begin() {
      count = 0
    },
    end() {
      mesh.visible = count > 0
      if (!count) return
      geo.setDrawRange(0, count * 6)
      buffer.clearUpdateRanges()
      buffer.addUpdateRange(0, count * 40)
      buffer.needsUpdate = true
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
}
const hash = (k: number) => {
  let n = (Math.imul(k, 747796405) + 2891336453) >>> 0
  n = Math.imul(n ^ (n >>> 16), 2246822519)
  return (n & 65535) / 65536
}
export function strikes(bank: Bank, m: Motion) {
  return bank.contacts
    .filter(x => x.kind === 'Strike')
    .map((x, i) => ({
      p: new T.Vector3().fromArray(x.p),
      axis: new T.Vector3().fromArray(x.n),
      t: x.t,
      seed: ((i + 1) * 17) % 971,
      r: m.radius,
    }))
}
export type Strikes = ReturnType<typeof strikes>

function front(root: T.Group, events: Strikes, depth: T.Node) {
  const batch = quads(root, 27 * events.length, false, depth)
  const tmp = new T.Vector3(),
    width = new T.Vector3(),
    mid = new T.Vector3(),
    long = new T.Vector3()
  const p = new T.Vector3(),
    view = new T.Vector3(),
    axis = new T.Vector3(),
    right = new T.Vector3(),
    up = new T.Vector3()
  const tangent = new T.Vector3(),
    out = new T.Vector3(),
    a0 = new T.Vector3(),
    a1 = new T.Vector3()
  const c = new T.Vector3(0.39, 0.84, 1),
    white = new T.Vector3(1, 1, 1),
    tint = new T.Vector3()
  function line(a: T.Vector3, b: T.Vector3, w: number, color: T.Vector3, style: number) {
    long.subVectors(b, a).multiplyScalar(0.5)
    mid.copy(a).add(long)
    width.crossVectors(long, view).normalize().multiplyScalar(w)
    batch.quad(mid, long, width, style, 0, color)
  }
  return {
    draw(f: Frame) {
      batch.begin()
      for (const e of events) {
        const u = (f.t - e.t) / 0.31
        if (u < 0 || u >= 1) continue
        view.subVectors(f.camera.position, e.p)
        const dist = view.length()
        if (dist < 0.68) continue
        view.normalize()
        up.setFromMatrixColumn(f.camera.matrixWorld, 1)
        right.crossVectors(up, view).normalize()
        up.crossVectors(view, right)
        const r = e.r,
          fade = 1 - u,
          scale = T.MathUtils.clamp(dist * 0.022, 0.83, 2.8)
        const flash = Math.exp(-u * 8.4),
          size = Math.min(r * 0.56, 3.2) * (0.51 + 0.49 * flash)
        p.copy(e.p).addScaledVector(view, Math.min(0.23, dist * 0.016))
        tangent.copy(e.axis).setY(0).normalize()
        out.set(tangent.z, 0, -tangent.x)
        a0.copy(p)
          .addScaledVector(tangent, -0.84 * r)
          .addScaledVector(out, 0.32 * r)
        for (let j = 1; j <= 12; j++) {
          const x = j / 6 - 1
          a1.copy(p)
            .addScaledVector(tangent, x * 0.84 * r)
            .addScaledVector(out, x * x * 0.32 * r)
          line(a0, a1, 0.118 * scale, tint.copy(c).multiplyScalar(4.7 * fade * (1 - x * x)), 4)
          a0.copy(a1)
        }
        batch.quad(
          p,
          tmp.copy(right).multiplyScalar(size),
          axis.copy(up).multiplyScalar(size),
          0,
          0,
          tint
            .copy(c)
            .lerp(white, 0.56)
            .multiplyScalar(flash * fade * 3.7),
        )
        batch.quad(
          p,
          tmp.copy(right).multiplyScalar(size * 4.1),
          axis.copy(up).multiplyScalar(size * 0.074),
          1,
          0,
          tint.copy(c).multiplyScalar(7 * flash * fade),
        )
        for (let j = 0; j < 14; j++) {
          const id = e.seed + j * 37,
            h = hash(id),
            g = hash(id + 1),
            b = hash(id + 2)
          const a = j * 2.4 + g * 0.71
          axis
            .copy(e.axis)
            .multiplyScalar(j % 2 === 0 ? 1 : -1)
            .addScaledVector(right, 0.2 * Math.cos(a))
            .addScaledVector(up, 0.2 * Math.sin(a))
            .normalize()
          const extent = r * (0.26 + 0.83 * b)
          a0.copy(p).addScaledVector(axis, extent * u * (1.68 - 0.68 * u))
          a1.copy(a0).addScaledVector(axis, extent * 0.28 * (1 - 0.72 * u))
          line(
            a0,
            a1,
            0.042 + 0.055 * h,
            tint.copy(c).multiplyScalar((1.1 + g * 5.3) * fade * fade * 1.15),
            1,
          )
        }
      }
      batch.end()
    },
    dispose: batch.dispose,
  }
}

const chipColor = wgslFn<T.Node[]>(`
fn bladeChip(p:vec3f,n:vec3f,age:f32,grit:texture_2d<f32>,gs:sampler)->vec4f{
  let uv=p.xy+p.z*vec2f(.527,.33);
  let grain=textureSample(grit,gs,uv).rg;
  let a=.64*grain.y+.36*fract(sin(dot(floor(uv*8.),vec2f(13.19,11.89)))*4120.278);
  if(a+.15<age*1.31){discard;}
  let light=.23+.81*saturate(dot(n,vec3f(.58,.69,-.43)))+.11*n.y;
  return vec4f(vec3f(.12,.14,.17)*light*(.39+.94*grain.x+.17*a),1.);
}`)
function splinter(root: T.Group, bank: Bank) {
  const ring = [
    [-0.61, 0.04, 0.17],
    [-0.21, -0.035, 0.51],
    [0.46, -0.08, 0.32],
    [0.53, 0.01, -0.24],
    [-0.15, 0.12, -0.47],
  ]
  const positions: number[] = []
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3()
  for (let j = 0; j < 5; j++)
    for (const tip of [
      [-0.18, 0.38, -0.02],
      [0.18, -0.27, -0.05],
    ]) {
      const l = ring[j],
        r = ring[(j + 1) % 5]
      const backwards = a.fromArray(l).sub(b.fromArray(r)).cross(c.fromArray(tip).sub(b)).dot(b) < 0
      positions.push(...(backwards ? r : l), ...(backwards ? l : r), ...tip)
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  const ages = new T.InstancedBufferAttribute(new Float32Array(80), 1)
  geo.setAttribute('chipAge', ages)
  const mat = new T.NodeMaterial()
  mat.name = 'Blade | Talus'
  mat.side = T.DoubleSide
  mat.fragmentNode = chipColor(
    positionLocal,
    normalWorld,
    attribute('chipAge', 'float'),
    ...bindings(bank.maps.Grain),
  )
  const mesh = new T.InstancedMesh(geo, mat, 80)
  mesh.name = mat.name
  mesh.frustumCulled = false
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  root.add(mesh)
  return {
    mesh,
    ages,
    dispose() {
      geo.dispose()
      mat.dispose()
      mesh.dispose()
    },
  }
}
interface Flight {
  t: number
  clock: number
  p: T.Vector3
  v: T.Vector3
}

function trajectory(s: Flight, t: number, floor: number, p: T.Vector3, v?: T.Vector3) {
  const age = t - s.t
  p.copy(s.p).addScaledVector(s.v, age)
  p.y -= 4.905 * age * age
  if (p.y >= floor) {
    if (v) {
      v.copy(s.v)
      v.y -= 9.81 * age
    }
    return s.clock + age
  }
  const hit = (s.v.y + Math.sqrt(Math.max(0, s.v.y * s.v.y + 19.62 * (s.p.y - floor)))) / 9.81
  const dt = Math.max(0, age - hit)
  p.copy(s.p).addScaledVector(s.v, hit + 0.12 * (1 - Math.exp(-2 * dt)))
  p.y = floor + 0.14 * Math.abs(Math.sin(dt * 15)) * Math.exp(-dt * 6)
  if (v)
    v.copy(s.v)
      .setY(0)
      .multiplyScalar(0.24 * Math.exp(-2 * dt))
  return s.clock + hit + 0.05 * (1 - Math.exp(-5 * dt))
}
function debrisPath(m: Motion) {
  const up = new T.Vector3(0, 1, 0)
  const events = m.hits
    .filter(x => x.t > m.cut + 0.005)
    .map(x => {
      const d = new T.Vector3(0, 0, -1).applyQuaternion(x.q).addScaledVector(up, 0.35).normalize()
      return { t: x.t, p: m.target, r: m.radius * 0.9, d, power: 9 * 0.42 }
    })
  events.push({ t: m.burst, p: m.target, r: m.wave.r * 0.45, d: up, power: 7 })
  events.push({ t: m.burst, p: m.target, r: m.radius * 0.9 * 1.7, d: up, power: 7 })
  events.sort((a, b) => a.t - b.t)
  return (t: number, p: T.Vector3, v: T.Vector3, floor: number) => {
    const segments: Flight[] = [{ t, p, v, clock: 0 }]
    for (const event of events) {
      if (event.t - t < 0.1) continue
      const now = new T.Vector3(),
        vel = new T.Vector3()
      const clock = trajectory(segments.at(-1)!, event.t, floor, now, vel)
      const radial = now.clone().sub(event.p)
      if (radial.lengthSq() > (event.r + 0.25) ** 2) continue
      radial.normalize().add(event.d).addScaledVector(up, 0.54).normalize()
      vel.addScaledVector(radial, event.power)
      segments.push({ t: event.t, p: now, v: vel, clock })
    }
    return segments
  }
}
export function impacts(root: T.Group, bank: Bank, m: Motion, pulses: Strikes, depth: T.Node) {
  const path = debrisPath(m)
  const air = front(root, pulses, depth)
  const dust = quads(root, 72, true, depth)
  const chips = splinter(root, bank)
  let seed = 427
  const rng = () => hash(++seed)
  const sphere = () => {
    const y = 2 * rng() - 1,
      angle = TAU * rng(),
      r = Math.sqrt(1 - y * y)
    return new T.Vector3(Math.cos(angle) * r, y, -Math.sin(angle) * r).multiplyScalar(Math.cbrt(rng()))
  }
  const up = new T.Vector3(0, 1, 0)
  // Capacity is reserved at birth. Releasing an expired slot cannot make a
  // previously discarded fragment pop up midway through its flight.
  const chipExpiry: number[] = [],
    dustExpiry: number[] = []
  function slots(expiry: number[], birth: number, max: number) {
    for (let i = expiry.length - 1; i >= 0; i--) if (expiry[i] <= birth) expiry.splice(i, 1)
    return max - expiry.length
  }
  const cloud = bank.contacts
    .filter(h => h.kind !== 'Strike')
    .map(h => {
      const source = new T.Vector3().fromArray(h.p)
      const normal = new T.Vector3().fromArray(h.n)
      const r = Math.sqrt(T.MathUtils.clamp(0.23 * h.size, 0.7, 5))
      const freeGusts = slots(dustExpiry, h.t, 72)
      const freeShards = slots(chipExpiry, h.t, 80)
      const gusts = Array.from({ length: 7 }, (_, i) => {
        const v = sphere()
        v.y *= 0.56
        return {
          p: source
            .clone()
            .addScaledVector(normal, 0.42)
            .addScaledVector(v, 0.52 * r),
          v: v.multiplyScalar(1.6).addScaledVector(normal, 0.61).addScaledVector(up, 0.49).multiplyScalar(r),
          birth: h.t + i * 0.019,
          life: mix(1.07, 2.3, rng()),
          radius: r * mix(0.85, 1.82, rng()),
          seed: rng() * 27,
        }
      })
      gusts.length = Math.min(freeGusts, gusts.length)
      for (const g of gusts) dustExpiry.push(g.birth + g.life)
      const shards = Array.from({ length: 10 }, (_, i) => {
        const scatter = sphere()
        const dir = normal
          .clone()
          .multiplyScalar(0.88)
          .addScaledVector(scatter, 1.15)
          .addScaledVector(up, 0.45)
          .normalize()
        const scale = r * mix(0.075, 0.29, rng()) * (i < 2 ? 1.42 : 1)
        const p = source
          .clone()
          .addScaledVector(normal, 0.32 + scale)
          .addScaledVector(scatter, r * 0.45)
        const v = dir.multiplyScalar(mix(2.2, 6.8, rng())).addScaledVector(up, mix(1.1, 3.4, rng()))
        const spin = sphere().multiplyScalar(8),
          seed = rng() * TAU
        const size = new T.Vector3(1, mix(0.42, 1.1, rng()), mix(0.48, 1.08, rng())).multiplyScalar(scale)
        return { spin, seed, birth: h.t, scale: size, segments: path(h.t, p, v, 0.25 * size.y) }
      })
      shards.length = Math.min(freeShards, shards.length)
      for (const s of shards) chipExpiry.push(s.birth + 4.3)
      return { gusts, shards }
    })
  const x = new T.Vector3(),
    y = new T.Vector3(),
    p = new T.Vector3(),
    right = new T.Vector3(),
    rise = new T.Vector3()
  const drift = new T.Vector3(1.1, 0.59, -0.23)
  const matrix = new T.Matrix4(),
    rot = new T.Quaternion(),
    euler = new T.Euler()
  return {
    draw(f: Frame) {
      air.draw(f)
      right.setFromMatrixColumn(f.camera.matrixWorld, 0)
      rise.setFromMatrixColumn(f.camera.matrixWorld, 1)
      dust.begin()
      let n = 0
      for (const group of cloud) {
        for (const s of group.gusts) {
          const age = (f.t - s.birth) / s.life
          if (age <= 0 || age >= 1) continue
          p.copy(s.p)
            .addScaledVector(s.v, 1 - Math.exp(-3 * age))
            .addScaledVector(drift, age * s.life)
          const r = s.radius * (0.27 + 0.86 * Math.sqrt(age))
          dust.quad(p, x.copy(right).multiplyScalar(r), y.copy(rise).multiplyScalar(r * 0.86), age, s.seed)
        }
        for (const s of group.shards) {
          const age = f.t - s.birth
          if (age < 0 || age >= 4.3 || n >= 80) continue
          let j = s.segments.length - 1
          while (j > 0 && s.segments[j].t > f.t) j--
          const clock = trajectory(s.segments[j], f.t, 0.25 * s.scale.y, p)
          rot.setFromEuler(euler.set(s.seed + s.spin.x * clock, s.spin.y * clock, s.spin.z * clock))
          chips.mesh.setMatrixAt(n, matrix.compose(p, rot, s.scale))
          chips.ages.setX(n++, clamp((age - 3.65) / 0.65))
        }
      }
      chips.mesh.visible = n > 0
      chips.mesh.count = n
      if (n) {
        chips.mesh.instanceMatrix.needsUpdate = true
        chips.ages.needsUpdate = true
      }
      dust.end()
    },
    dispose() {
      air.dispose()
      dust.dispose()
      chips.dispose()
    },
  }
}
