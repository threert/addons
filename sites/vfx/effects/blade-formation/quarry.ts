import * as T from 'three/webgpu'
import { attribute, normalWorld, positionView, texture, uniform, uv, vec2, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { Batch } from './geometry.ts'
import { surface } from './shaders.ts'
import { strataNoise } from './bed.ts'

type V = T.Vector3
const V3 = T.Vector3
const { PI, cos, sin, sqrt, min, max, exp } = Math
const clamp = (x: number) => max(0, min(1, x))
const Y = new V3(0, 1, 0)

const contacts = [
  [299, 19.992, 4.49, -13.525, -0.83, 0.117, -0.546, 17.995], // Monolith 215
  [305, 15.514, 0.372, -18.97, 0.92, -0.115, -0.374, 5.393],
  [311, 13.625, 0.246, -14.241, 0.134, -0.08, 0.988, 3.778],
  [323, 12.439, -0.5, -23.812, -0.136, 0.159, 0.978, 17.113], // Stump 114
  [323, 11.306, -0.189, -20.631, 0.956, 0.256, -0.145, 4.932],
  [341, 9.242, 0.9, -14.933, -0.535, -0.383, 0.753, 7.602],
  [347, 27.878, 1.023, -9.931, 0.22, -0.975, 0.003, 17.127], // loose stone
  [353, 15.376, 1.728, -27.076, -0.382, -0.917, 0.112, 17.703],
  [392, 15.397, 0.759, -17.301, 0.825, -0.252, 0.507, 5.918],
  [392, 21.733, 0.758, -14.707, -0.944, -0.245, -0.222, 17.144],
  [392, 14.695, 0.518, -15.115, 0.979, -0.176, -0.107, 3.794],
]

const dustShader = wgslFn(
  /* wgsl */ `
fn courtQuarry(tc:vec4f,fx:vec4f,z:f32,scene:f32,smoke:f32,noise:f32)->vec4f {
  let q=tc.xy;
  let age=tc.w;
  let soft=max(0.,scene-z);
  if(tc.z<.5) {
    let p=q*2.79+vec2f(fx.r)+vec2f(.21,-.39)*age;
    let n=bedNoise(p);
    let k=vec2f(p.x*.81-p.y*.59,p.x*.59+p.y*.81);
    let m=bedNoise(k*2.18+vec2f(n+age*.73));
    let h=bedNoise(p*5.1+vec2f(m-.37*age));
    let field=.53*n+.32*m+.15*h;
    let shape=saturate(1.-dot(q,q));
    var a=smoothstep(.01,.29,shape)*smoothstep(.01,.11,age)*(1.-smoothstep(.21,.98,age));
    a*=smoothstep(.16,.76,field+shape*.41-.22*age)*shape;
    a*=saturate(soft*1.45)*smoothstep(.65,3.1,z)*.57;
    let c=vec3f(.174,.187,.204)*(.52+.67*field+.31*q.y);
    return vec4f(c*a,a);
  }
  if(tc.z<1.5) {
    // FX_Break_Stone / M_FX_World_Dust. Particle alpha drives erosion.
    let amount=1.-fx.w;
    let threshold=mix(-.3,1.3,amount);
    let keep=smoothstep(threshold-.3,threshold+.3,noise);
    let c=mix(vec3f(.05,.055,.065),vec3f(.22,.24,.27),smoothstep(0.,1.,smoke));
    let alpha=saturate(smoke*1.2)*saturate(soft/1.2)*keep;
    return vec4f(c*alpha,alpha);
  }
  var a=exp2(-dot(q,q)*7.7);
  if(tc.z>2.5){a=exp2(-7.*q.x*q.x-3.*q.y*q.y)*saturate(1.-abs(q.y));}
  return vec4f(fx.rgb*fx.w*a,0.);
}
` + strataNoise,
)
const shardShader = wgslFn(
  /* wgsl */ `
fn courtChip(n:vec3f,coord:vec2f,grain:vec4f,fade:f32)->vec4f{
  let a=.64*grain.a+.36*bedNoise(coord*8.);
  if(a+.15<fade*1.31){discard;}
  let l=.23+.81*saturate(dot(n,vec3f(.58,.69,-.43)))+.11*n.y;
  return vec4f(vec3f(.12,.14,.17)*l*(.39+.94*grain.b+.17*a),1.);
}
` + strataNoise,
)

function stone(grain: T.Texture) {
  const ring = [
    [-0.61, 0.04, -0.17],
    [-0.21, -0.035, -0.51],
    [0.46, -0.08, -0.32],
    [0.53, 0.01, 0.24],
    [-0.15, 0.12, 0.47],
  ]
  const verts: number[] = [],
    coords: number[] = []
  for (let j = 0; j < 5; j++) {
    for (const tip of [
      [-0.18, 0.38, 0.02],
      [0.18, -0.27, 0.05],
    ]) {
      const [a, b, c] = [ring[j], ring[(j + 1) % 5], tip].map(p => new V3(p[0], p[1], -p[2]))
      const front = new V3().crossVectors(b.clone().sub(a), c.clone().sub(a)).dot(a) > 0
      for (const p of front ? [a, b, c] : [a, c, b]) {
        verts.push(p.x, p.y, p.z)
        coords.push(p.x - 0.527 * p.z, p.y - 0.33 * p.z)
      }
    }
  }
  const geo = new T.BufferGeometry()
  const fade = new T.InstancedBufferAttribute(new Float32Array(80), 1)
  fade.setUsage(T.DynamicDrawUsage)
  geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(coords, 2))
  geo.setAttribute('chipFade', fade)
  geo.computeVertexNormals()
  const mat = surface('Talus chips', T.FrontSide, true)
  mat.transparent = false
  mat.blending = T.NoBlending
  mat.fragmentNode = shardShader(normalWorld, uv(), texture(grain, uv()), attribute('chipFade', 'float'))
  const mesh = new T.InstancedMesh(geo, mat, 80)
  mesh.name = mat.name
  mesh.frustumCulled = false
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  mesh.visible = false
  return {
    mesh,
    fade,
    dispose() {
      mesh.removeFromParent()
      mesh.dispose()
      geo.dispose()
      mat.dispose()
    },
  }
}

interface Puff {
  at: V
  v: V
  kind: number
  born: number
  life: number
  radius: number
  seed: number
  spin: number
}
interface Chip {
  born: number
  scale: V
  axis: V
  q: T.Quaternion
  fade: number
  path: Float32Array
  stop: number
}

// Deterministic fixed-step trajectories allow a fresh seek into the middle
// of a burst. Large pieces and their cuts belong to the shared stage.
function emit(h: Host) {
  const dust: Puff[] = [],
    chips: Chip[] = []
  const start = h.at(5),
    center = start.marks.Target ?? start.aim
  const front = center.clone().sub(start.hero).setY(0).normalize()
  const side = front.clone().cross(Y)
  const pulses = Array.from({ length: 13 }, (_, i) => {
    const a = i * 2.39996,
      r = i === 12 ? 0 : 16 * 0.84 * sqrt((i + 0.45) / 12)
    const origin = center
      .clone()
      .addScaledVector(side, r * cos(a))
      .addScaledVector(front, r * sin(a))
    return { origin, at: i === 12 ? 392 : Math.ceil((4.99 + i * 0.101) * 60) - 1, r: i === 12 ? 16 : 3.4 }
  })
  let state = 0x53ddaa
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const range = (a: number, b: number) => a + (b - a) * rand()
  function sphere() {
    const x = new V3()
    do {
      x.set(range(-1, 1), range(-1, 1), range(-1, 1))
    } while (x.lengthSq() > 1)
    return x
  }
  const kick = new V3()
  let lastBurst = -1
  for (const [tick, x, y, z, nx, ny, nz, size] of contacts) {
    const born = tick / 60,
      origin = new V3(x, y, z),
      n = new V3(nx, ny, nz).normalize()
    const r = sqrt(max(0.65, min(6, size * 0.21)))
    const active = chips.filter(c => c.fade + 0.82 > born).length
    for (let j = 0; j < min(10, 80 - active); j++) {
      const v = sphere(),
        s = r * range(0.075, 0.29) * (j < 2 ? 1.42 : 1)
      const p = origin
        .clone()
        .addScaledVector(n, 0.32 + s)
        .addScaledVector(v, r * 0.45)
      const velocity = v
        .multiplyScalar(1.15)
        .addScaledVector(n, 0.88)
        .addScaledVector(Y, 0.45)
        .normalize()
        .multiplyScalar(range(2.2, 6.8))
        .addScaledVector(Y, range(1.1, 3.4))
      const scale = new V3(s, s * range(0.42, 1.1), s * range(0.48, 1.08))
      const axis = sphere()
      const q = new T.Quaternion().setFromAxisAngle(sphere().normalize(), 2 * PI * rand())
      const path = new Float32Array(260 * 3)
      let fade = born + 3.65,
        stop = 4.3
      for (let t = 0; t < 260; t++) {
        const age = t / 60
        if (t > 6) {
          for (const pulse of pulses)
            if (tick + t === pulse.at) {
              kick.subVectors(p, pulse.origin)
              if (kick.lengthSq() < (pulse.r + 0.25) ** 2) {
                const huge = pulse.r > 10
                kick
                  .normalize()
                  .addScaledVector(Y, huge ? 1.54 : -0.46)
                  .normalize()
                velocity.addScaledVector(kick, huge ? 6.3 : 2.1)
              }
            }
        }
        if (p.y < s * 0.25 && velocity.y <= 0) {
          p.y = s * 0.25
          velocity.x *= 0.69
          velocity.z *= 0.69
          velocity.y = velocity.y < -0.55 ? -0.24 * velocity.y : 0
          stop = min(stop, age + 0.11)
          fade = min(fade, born + max(0.75, age + 0.48))
        }
        p.toArray(path, t * 3)
        velocity.y -= 9.81 / 60
        p.addScaledVector(velocity, 1 / 60)
      }
      chips.push({ born, scale, axis, q, fade, path, stop })
    }
    for (let i = 0; i < 7; i++) {
      const s = sphere()
      s.y *= 0.56
      const at = origin
        .clone()
        .addScaledVector(n, 0.42)
        .addScaledVector(s, 0.52 * r)
      const v = s.multiplyScalar(1.6).addScaledVector(n, 0.61).addScaledVector(Y, 0.49).multiplyScalar(r)
      dust.push({
        at,
        v,
        born: born + i * 0.019,
        kind: 0,
        life: range(1.07, 2.3),
        radius: r * range(0.85, 1.82),
        seed: rand() * 27,
        spin: 0,
      })
    }
    // The break prefab has a separate rate limit. The secondary hit
    // uses the smaller FX_Hit_Debris preset with its own surface normal.
    if (born - lastBurst < 0.05) continue
    lastBurst = born
    const loose = tick >= 347,
      scale = loose ? min(2.6, size * 0.3) : min(5, max(0.8, size * 0.22))
    const dir = loose ? n : new V3(0, -1, 0)
    const cone = (deg: number) =>
      sphere()
        .multiplyScalar(sin((deg * PI) / 180))
        .add(dir)
        .normalize()
    for (let j = 0; j < (loose ? 3 : 14); j++) {
      const round = j >= 9
      const ray = round ? sphere().normalize() : cone(loose ? 40 : 38)
      const at = origin.clone().addScaledVector(sphere(), scale * (round ? 0.6 : loose ? 0.3 : 0.5))
      const v = ray.multiplyScalar(loose ? range(0.6, 2.2) : round ? range(0.5, 2.5) : range(1.5, 6))
      const life = loose ? range(0.6, 1) : round ? range(0.8, 1.4) : range(1.1, 2)
      const radius = 0.5 * scale * (loose ? range(0.7, 1.3) : round ? range(1.2, 2.2) : range(1.6, 3.2))
      dust.push({
        at,
        v,
        kind: loose ? 3 : round ? 2 : 1,
        born,
        life,
        radius,
        seed: rand() * PI * 2,
        spin: range(-0.35, 0.35),
      })
    }
    dust.push({
      at: origin,
      v: n,
      kind: 4,
      born,
      life: loose ? 0.12 : 0.14,
      radius: scale * (loose ? 0.85 : 1.2),
      seed: 0,
      spin: 0,
    })
    for (let j = 0; j < (loose ? 11 : 12); j++) {
      const v = cone(loose ? 50 : 45).multiplyScalar(loose ? range(5, 14) : range(6, 16))
      dust.push({
        at: origin,
        v,
        kind: 5,
        born,
        life: loose ? range(0.18, 0.45) : range(0.2, 0.5),
        radius: scale * range(0.02, 0.045),
        seed: 0,
        spin: 0,
      })
    }
  }
  return { chips, dust: dust.reverse() }
}

export async function quarry(h: Host, depth: T.Node) {
  const { chips, dust } = emit(h)
  const maps = await Promise.all(
    ['RiftGrain', 'Smoke', 'NoiseCloud'].map(file =>
      new T.TextureLoader().loadAsync('fx/court/' + file + '.png'),
    ),
  )
  for (const map of maps) map.wrapS = map.wrapT = T.RepeatWrapping
  const solid = stone(maps[0])
  const clock = uniform(0)
  const mat = surface('Talus dust')
  const data = attribute('courtUv', 'vec4'),
    fx = attribute('courtFx', 'vec4')
  const coord = data.xy.mul(0.25).add(0.25).add(fx.yz)
  const drift = coord.mul(1.2).add(vec2(0.04, 0.08).mul(clock))
  mat.fragmentNode = dustShader(
    data,
    fx,
    positionView.z.negate(),
    depth,
    texture(maps[1], coord).r,
    texture(maps[2], drift).r,
  )
  const clouds = new Batch('Spall', 90, 4 * dust.length, mat)
  clouds.mesh.layers.set(2)
  h.root.add(solid.mesh, clouds.mesh)
  const pos = new V3(),
    u = new V3(),
    v = new V3(),
    axis = new V3(),
    camX = new V3(),
    camY = new V3(),
    view = new V3(),
    color = new V3()
  const turn = new T.Quaternion(),
    matrix = new T.Matrix4()
  function draw(f: Frame) {
    const now = f.t
    clock.value = f.marks.game?.x ?? now
    let k = 0
    const { mesh, fade } = solid
    for (const chip of chips) {
      const age = now - chip.born
      if (age < 0 || age > 4.3) continue
      const decay = max((now - chip.fade) / 0.82, (age - 3.65) / 0.65)
      if (decay >= 1) continue
      const i = Math.floor(age * 60)
      pos.fromArray(chip.path, 3 * i).lerp(u.fromArray(chip.path, 3 * (i + 1)), age * 60 - i)
      turn
        .setFromAxisAngle(axis.copy(chip.axis).normalize(), chip.axis.length() * 8 * min(chip.stop, age))
        .multiply(chip.q)
      mesh.setMatrixAt(k, matrix.compose(pos, turn, chip.scale))
      fade.setX(k++, max(0, decay))
    }
    mesh.visible = k > 0
    mesh.count = k
    if (k) {
      mesh.instanceMatrix.needsUpdate = true
      fade.needsUpdate = true
    }
    camX.set(1, 0, 0).applyQuaternion(f.camera.quaternion)
    camY.set(0, 1, 0).applyQuaternion(f.camera.quaternion)
    view.set(0, 0, 1).applyQuaternion(f.camera.quaternion)
    for (const puff of dust) {
      const age = now - puff.born,
        t = age / puff.life
      if (t < 0 || t >= 1) continue
      const { at, kind, radius, seed, spin } = puff
      if (kind === 0) {
        pos.copy(at).addScaledVector(puff.v, 1 - exp(-3 * t))
        pos.x += age * 1.1
        pos.y += age * 0.59
        pos.z -= age * 0.23
        const r = radius * (0.27 + 0.86 * sqrt(t))
        clouds.quad(
          pos,
          u.copy(camX).multiplyScalar(r),
          v.copy(camY).multiplyScalar(0.86 * r),
          0,
          color.set(seed, 0, 0),
          1,
          t,
        )
      } else if (kind < 4) {
        const drag = kind === 1 ? 2.2 : kind === 2 ? 1.5 : 2
        pos.copy(at).addScaledVector(puff.v, (1 - exp(-age * drag)) / drag)
        const angle = seed + spin * age
        const r =
          radius * (kind === 1 ? (t < 0.3 ? 0.45 + (0.55 * t) / 0.3 : 1 + (0.6 * (t - 0.3)) / 0.7) : 0.5 + t)
        const alpha =
          kind === 1
            ? t < 0.08
              ? (0.55 * t) / 0.08
              : t < 0.5
                ? 0.55 - (0.25 * (t - 0.08)) / 0.42
                : 0.6 * (1 - t)
            : (kind === 2 ? 0.4 : 0.35) * min(t / 0.1, (1 - t) / 0.9)
        u.copy(camX)
          .multiplyScalar(r * cos(angle))
          .addScaledVector(camY, r * sin(angle))
        v.copy(camY)
          .multiplyScalar(r * cos(angle))
          .addScaledVector(camX, -r * sin(angle))
        const cell = Math.floor(4 * t)
        clouds.quad(pos, u, v, 1, color.set(seed, (cell % 2) * 0.5, cell < 2 ? 0.5 : 0), alpha, t)
      } else if (kind === 4) {
        const r = radius * (t < 0.3 ? 0.4 + 2 * t : 1 - (0.3 * (t - 0.3)) / 0.7)
        clouds.quad(
          at,
          u.copy(camX).multiplyScalar(r),
          v.copy(camY).multiplyScalar(r),
          2,
          color.set(0.79, 0.92, 1),
          0.88 * (1 - t),
          t,
        )
      } else {
        pos.copy(at).addScaledVector(puff.v, (1 - exp(-age * 2)) * 0.5)
        pos.y -= age * age * 2.94
        v.copy(puff.v).multiplyScalar(exp(-age * 2))
        v.y -= age * 5.88
        u.crossVectors(view, v).normalize().multiplyScalar(radius)
        v.multiplyScalar(0.022 + (radius * 1.25) / max(1, v.length()))
        clouds.quad(pos, u, v, 3, color.set(0.59, 0.84, 1), 2.6 * clamp(2 * (1 - t)), t)
      }
    }
    clouds.upload()
  }
  function dispose() {
    solid.dispose()
    clouds.dispose()
    for (const map of maps) map.dispose()
  }
  return { draw, dispose }
}
