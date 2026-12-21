import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { V, up, saturate } from './state.ts'

export interface Landing {
  birth: number
  point: T.Vector3
  size: number
  seed: number
  normal?: T.Vector3
}
type Quad = (
  p: T.Vector3,
  x: T.Vector3,
  y: T.Vector3,
  kind: number,
  r: number,
  g: number,
  b: number,
  a?: number,
  frame?: number,
) => void

const hash = K.wgsl(/* wgsl */ `
fn quarryHash(q:vec2f) -> f32 {
    let p=fract(vec3f(q,7.3)*.3183099+vec3f(.1))*17.;
    return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}`)
const noise = K.wgsl(
  /* wgsl */ `
fn quarryNoise(q:vec2f) -> f32 {
    let i=floor(q);
    let r=fract(q);
    let f=r*r*(vec2f(3.)-2.*r);
    return mix(mix(quarryHash(i),quarryHash(i+vec2f(1.,0.)),f.x),
               mix(quarryHash(i+vec2f(0.,1.)),quarryHash(i+vec2f(1.)),f.x),f.y);
}`,
  [hash],
)

// TalusDust. The smoke cards also use the opaque depth to soften the
// attachment at the fresh stone cut as the fractured pieces pull apart.
export const dust = K.wgsl(
  /* wgsl */ `
fn quarryDust(q:vec2f,seed:f32,age:f32,gap:f32,eyeZ:f32) -> vec4f {
    let p=q*2.79+vec2f(seed)+vec2f(.21,-.39)*age;
    let n=quarryNoise(p);
    let k=vec2f(p.x*.81-p.y*.59,p.x*.59+p.y*.81);
    let m=quarryNoise(k*2.18+vec2f(n+age*.73));
    let h=quarryNoise(p*5.1+vec2f(m-.37*age));
    let field=.53*n+.32*m+.15*h;
    let shape=saturate(1.-dot(q,q));
    var a=smoothstep(.01,.29,shape)*smoothstep(.01,.11,age)*(1.-smoothstep(.21,.98,age));
    a*=smoothstep(.16,.76,field+shape*.41-.22*age)*shape;
    a*=saturate(gap*1.45)*smoothstep(.65,3.1,eyeZ)*.57;
    let c=vec3f(.139,.151,.17)*(.52+.67*field+.31*q.y);
    return vec4f(c*a,a);
}`,
  [noise],
)

const chip = K.wgslFn<T.Node[]>(
  /* wgsl */ `
fn quarryChip(p:vec3f,n:vec3f,fade:f32,grit:texture_2d<f32>,rep:sampler) -> vec4f {
    let uv=p.xy-p.z*vec2f(.527,.33);
    let r=textureSample(grit,rep,uv).ba;
    let a=.64*r.g+.36*quarryNoise(uv*8.);
    if(a+.15<fade*1.31){discard;}
    let l=.23+.81*saturate(dot(n,vec3f(.58,.69,-.43)))+.11*n.y;
    return vec4f(vec3f(.12,.14,.17)*l*(.39+.94*r.r+.17*a),1.);
}`,
  [noise],
)

function talus() {
  const ring = [
    new V(-0.61, 0.04, 0.17),
    new V(-0.21, -0.035, 0.51),
    new V(0.46, -0.08, 0.32),
    new V(0.53, 0.01, -0.24),
    new V(-0.15, 0.12, -0.47),
  ]
  const positions: number[] = []
  for (let i = 0; i < 5; i++) {
    const p = ring[i],
      q = ring[(i + 1) % 5]
    for (const end of [new V(-0.18, 0.38, -0.02), new V(0.18, -0.27, -0.05)]) {
      const facing = new V().crossVectors(q.clone().sub(p), end.clone().sub(p)).dot(p)
      for (const v of facing < 0 ? [p, end, q] : [p, q, end]) positions.push(v.x, v.y, v.z)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.computeVertexNormals()
  return g
}

function burst(site: Landing) {
  const { birth, point, size } = site
  const big = !site.normal
  const normal = site.normal ?? up
  const rotation = new T.Quaternion().setFromUnitVectors(up, normal)
  const r = Math.sqrt(T.MathUtils.clamp(0.23 * size, 0.7, 5))
  let seed = 513 + Math.round(site.seed * 23341)
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const range = (lo: number, hi: number) => lo + (hi - lo) * rnd()
  function sphere() {
    const z = 2 * rnd() - 1,
      t = rnd() * 2 * Math.PI,
      w = Math.sqrt(1 - z * z)
    return new V(Math.cos(t) * w, z, Math.sin(t) * w).multiplyScalar(Math.cbrt(rnd()))
  }
  const pieces = Array.from({ length: big ? 16 : 10 }, (_, i) => {
    const scatter = sphere()
    const scale = r * range(0.075, 0.29) * (i < 2 ? 1.42 : 1)
    const extent = new V(1, range(0.42, 1.1), range(0.48, 1.08)).multiplyScalar(scale)
    const start = point
      .clone()
      .addScaledVector(normal, 0.32 + scale)
      .addScaledVector(scatter, r * 0.45)
    const speed = scatter
      .multiplyScalar(1.15)
      .addScaledVector(normal, 0.88)
      .addScaledVector(up, 0.45)
      .normalize()
      .multiplyScalar(range(2.2, 6.8))
      .addScaledVector(up, range(1.1, 3.4))
    const pose = new T.Quaternion().setFromAxisAngle(sphere().normalize(), rnd() * Math.PI * 2)
    const axis = sphere()
    const spin = axis.length() * 8
    axis.normalize()
    // First crossing of the supporting cut plane, followed by TalusFade.
    const land =
      (speed.y + Math.sqrt(speed.y ** 2 + 19.62 * Math.max(0, start.y - (big ? point.y : 0)))) / 9.81
    return { start, speed, extent, pose, axis, spin, land }
  })
  const clouds = Array.from({ length: big ? 11 : 7 }, (_, i) => {
    const v = sphere()
    v.y *= 0.56
    const start = point
      .clone()
      .addScaledVector(normal, 0.42)
      .addScaledVector(v, r * 0.52)
    const speed = v
      .multiplyScalar(1.6)
      .addScaledVector(normal, 0.61)
      .addScaledVector(up, 0.49)
      .multiplyScalar(r)
    return {
      start,
      speed,
      birth: birth + i * 0.019,
      life: range(1.07, 2.3) * (big ? 1.32 : 0.89),
      radius: r * range(0.85, 1.82) * (big ? 1.43 : 1),
      seed: rnd() * 27,
    }
  })
  const mist = Array.from({ length: big ? 14 : 3 }, (_, i) => {
    const round = i >= 9
    const life = !big ? range(0.6, 1) : round ? range(0.8, 1.4) : range(1.1, 2)
    const size = !big ? range(0.7, 1.3) : round ? range(1.2, 2.2) : range(1.6, 3.2)
    const dir = sphere()
    if (!round) dir.setY(1.28).normalize().applyQuaternion(rotation)
    return {
      round,
      life,
      size,
      dir,
      speed: !big ? range(0.6, 2.2) : round ? range(0.5, 2.5) : range(1.5, 6),
      angle: rnd() * Math.PI * 2,
      spin: round ? 0 : range(-0.35, 0.35),
    }
  })
  const flecks = Array.from({ length: big ? 12 : 11 }, () => {
    const dir = sphere().setY(1).normalize().applyQuaternion(rotation)
    return big
      ? { dir, speed: range(6, 16), life: range(0.2, 0.5), size: range(0.04, 0.09) }
      : { dir, speed: range(5, 14), life: range(0.18, 0.45), size: range(0.035, 0.08) }
  })
  const scale = big ? T.MathUtils.clamp(size * 0.22, 1.5, 5) : T.MathUtils.clamp(size * 0.3, 0.6, 2.6)
  return { birth, point, pieces, clouds, mist, flecks, scale, big }
}

export function spall(h: Host, sites: Landing[], map: T.Texture) {
  const bursts = sites.map(burst)
  const count = Math.min(80, Math.max(1, 16 * sites.length))
  const fissure = new T.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(T.DynamicDrawUsage)
  const geo = talus()
  geo.setAttribute('quarryFade', fissure)
  const tex = K.texture(map)
  const mat = new T.MeshBasicNodeMaterial()
  mat.fragmentNode = chip(
    K.varying(K.positionGeometry),
    K.normalWorld,
    K.attribute('quarryFade', 'float'),
    tex,
    K.sampler(tex),
  )
  const chips = new T.InstancedMesh(geo, mat, count)
  chips.name = 'Solar | fresh talus'
  chips.instanceMatrix.setUsage(T.DynamicDrawUsage)
  chips.frustumCulled = false
  chips.visible = false
  h.root.add(chips)
  const p = new V(),
    x = new V(),
    y = new V(),
    v = new V()
  const q = new T.Quaternion(),
    matrix = new T.Matrix4()
  return {
    capacity: sites.length * 38,
    draw(t: number, right: T.Vector3, above: T.Vector3, look: T.Vector3, quad: Quad) {
      let n = 0,
        puffs = 0
      for (const b of bursts) {
        const age = t - b.birth
        if (age < 0 || age > 4.3) continue
        for (const c of b.pieces) {
          const fade = saturate((age - Math.max(0.75, c.land + 0.48)) / 0.82)
          if (fade >= 1 || n >= count) continue
          const s = Math.min(age, c.land)
          p.copy(c.start)
            .addScaledVector(c.speed, s)
            .addScaledVector(up, -4.905 * s * s)
          q.setFromAxisAngle(c.axis, s * c.spin).multiply(c.pose)
          chips.setMatrixAt(n, matrix.compose(p, q, c.extent))
          fissure.setX(n++, fade)
        }
        for (let i = b.clouds.length - 1; i >= 0; i--) {
          const g = b.clouds[i],
            a = (t - g.birth) / g.life
          if (a <= 0 || a >= 1 || puffs >= 72) continue
          puffs++
          p.copy(g.start).addScaledVector(g.speed, 1 - Math.exp(-3 * a))
          p.x += (b.big ? 0.2 : 1.1) * a * g.life
          p.y += (b.big ? 0.22 : 0.59) * a * g.life
          p.z -= 0.23 * a * g.life
          const r = g.radius * (0.27 + 0.86 * Math.sqrt(a))
          quad(
            p,
            x.copy(right).multiplyScalar(r),
            y.copy(above).multiplyScalar(0.86 * r),
            7,
            a,
            0,
            0,
            b.big ? 1 : 0.73,
            g.seed,
          )
        }
        for (const m of b.mist) {
          const u = age / m.life
          if (u >= 1) continue
          const drag = !b.big ? 2 : m.round ? 1.5 : 2.2
          const travel = (1 - Math.exp(-drag * age)) / drag
          p.copy(b.point).addScaledVector(m.dir, (!b.big ? 0.3 : m.round ? 0.6 : 0.5) + travel * m.speed)
          const r =
            0.5 *
            b.scale *
            m.size *
            (m.round || !b.big ? 0.5 + u : u < 0.3 ? 0.45 + (0.55 * u) / 0.3 : 1 + (0.6 * (u - 0.3)) / 0.7)
          const angle = m.angle + m.spin * age,
            dx = r * Math.cos(angle),
            dy = r * Math.sin(angle)
          const a =
            m.round || !b.big
              ? (b.big ? 0.4 : 0.35) * Math.min(u / 0.1, (1 - u) / 0.9)
              : Math.min((u / 0.08) * 0.55, 0.6 * (1 - u))
          quad(
            p,
            x.copy(right).multiplyScalar(dx).addScaledVector(above, dy),
            y.copy(above).multiplyScalar(dx).addScaledVector(right, -dy),
            8,
            0,
            0,
            0,
            a,
            Math.floor(4 * u),
          )
        }
        const flashLife = b.big ? 0.14 : 0.12
        if (age < flashLife) {
          const a = age / flashLife
          const size = (b.big ? 1.2 : 0.85) * b.scale * (a < 0.3 ? 0.4 + 2 * a : 1 - (0.3 * (a - 0.3)) / 0.7)
          quad(
            b.point,
            x.copy(right).multiplyScalar(size),
            y.copy(above).multiplyScalar(size),
            9,
            b.big ? 0 : 1,
            0,
            0,
            0.8 * (1 - a),
          )
        }
        for (const f of b.flecks) {
          const u = age / f.life
          if (u >= 1) continue
          const s = 0.5 * (1 - Math.exp(-2 * age))
          p.copy(b.point)
            .addScaledVector(f.dir, 0.3 + f.speed * s * b.scale * 0.57)
            .addScaledVector(up, -2.943 * (age - s))
          v.copy(f.dir)
            .multiplyScalar(f.speed * Math.exp(-2 * age))
            .addScaledVector(up, -5.886 * s)
          x.copy(v)
            .addScaledVector(look, -v.dot(look))
            .normalize()
            .multiplyScalar((f.size + 0.02 * v.length()) * b.scale * 0.77)
          y.crossVectors(x, look)
            .normalize()
            .multiplyScalar(f.size * 0.5 * b.scale)
          quad(p, x, y, 10, b.big ? 0 : 1, 0, 0, saturate(2 * (1 - u)))
        }
      }
      chips.visible = n > 0
      chips.count = n
      if (n > 0) {
        chips.instanceMatrix.needsUpdate = true
        fissure.needsUpdate = true
      }
    },
    dispose() {
      chips.removeFromParent()
      chips.dispose()
      geo.dispose()
      mat.dispose()
    },
  }
}
