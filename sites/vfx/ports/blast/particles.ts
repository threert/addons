import * as T from 'three/webgpu'
import { attribute, texture, uniform, uv, wgslFn } from 'three/tsl'
import {
  mesh,
  random,
  RAD,
  sat,
  smooth,
  surface,
  TAU,
  type Clock,
  type Draw,
  type Maps,
  type Timeline,
} from './core.ts'

const coronaProgram = wgslFn(`
fn solarLimb(coord:vec2f,cinder:vec3f)->vec4f {
  var p=coord*2.-vec2f(1.);
  let radius=length(p);
  let age=cinder.y;
  p.y/=1.+cinder.z*smoothstep(0.,.52,p.y);
  let d=length(p);
  let a=atan2(p.y,p.x+1e-6);
  let roll=a+d*3.8-age*4.6;
  let flame=sin(roll*3.+.78*sin(a*2.+age*6.));
  let braid=sin(roll*5.+age*12.+1.2*flame);
  let lobe=.42+.084*flame+.05*braid;
  let aa=max(.018,fwidth(d));
  let edge=1.-smoothstep(.006,.031+aa,abs(d-lobe));
  let arc=1.-smoothstep(.003,.021+aa,abs(d-.57+.09*braid));
  let body=1.-smoothstep(.19,.36+.043*flame,d);
  var rgb=vec3f(2.3,.82,.13)*body+vec3f(.51,.046,.004)*exp2(-5.*d);
  rgb+=vec3f(2.6,.57,.038)*edge*(.56+.42*braid);
  rgb+=vec3f(1.6,.24,.016)*arc*saturate(flame);
  return vec4f(rgb*cinder.x*(1.-smoothstep(.70,.98,radius)),0.);
}`)

// FX_Universal's particle ramp. The only absorbing particles are the soot
// clouds. Stars, coronas and sparks are premultiplied additive light.
const spriteProgram = wgslFn(`
fn explosionSprite(coord:vec2f,art:texture_2d<f32>,sam:sampler,low:vec4f,high:vec4f,tint:vec4f,smoke:f32)->vec4f {
  var v=pow(max(0.,textureSample(art,sam,coord).r),1.+.2*smoke);
  if(low.w<.1 && smoke<.5) {
    // The core can span the whole view on impact. Continue the soft tail
    // below one 8-bit mask step while retaining the texture's four rays.
    let c=abs(coord-vec2f(.5));
    let d=length(c);
    let radial=exp(select(-31.2*d*d,-17.4*d,low.w>.025))*(1.-smoothstep(.44,.5,d));
    let tail=(1.-smoothstep(.009,.025,v))*(1.-smoothstep(.003,.009,abs(radial-v)));
    v=mix(v,radial,tail);
  }
  let alpha=saturate(v*(1.+smoke*.6))*tint.w;
  let rgb=mix(low.rgb,high.rgb,smoothstep(low.w,high.w,v))*tint.rgb;
  return vec4f(rgb*alpha,alpha*smoke);
}`)

export function cards(
  parent: T.Object3D,
  name: string,
  count: number,
  order: number,
  material: T.Material,
  seeds = false,
) {
  const geo = new T.PlaneGeometry(1, 1)
  const tint = new T.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage)
  const phase = new T.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(T.DynamicDrawUsage)
  geo.setAttribute('particleTint', tint)
  if (seeds) geo.setAttribute('particlePhase', phase)
  const batch = new T.InstancedMesh(geo, material, count)
  batch.name = 'Explosion / ' + name
  batch.frustumCulled = false
  batch.renderOrder = order
  batch.instanceMatrix.setUsage(T.DynamicDrawUsage)
  parent.add(batch)
  const right = new T.Vector3(),
    up = new T.Vector3(),
    z = new T.Vector3()
  const x = new T.Vector3(),
    y = new T.Vector3(),
    matrix = new T.Matrix4()
  let used = 0
  function reset(camera: T.PerspectiveCamera) {
    used = 0
    right.setFromMatrixColumn(camera.matrixWorld, 0)
    up.setFromMatrixColumn(camera.matrixWorld, 1)
    z.setFromMatrixColumn(camera.matrixWorld, 2)
  }
  function push(p: T.Vector3, w: number, h: number, a: number, alpha: number, r = 1, g = 1, b = 1, seed = 0) {
    if (alpha <= 0.0001 || used >= count) return
    const c = Math.cos(a),
      s = Math.sin(a)
    x.copy(right)
      .multiplyScalar(c * w)
      .addScaledVector(up, s * w)
    y.copy(up)
      .multiplyScalar(c * h)
      .addScaledVector(right, -s * h)
    matrix.makeBasis(x, y, z).setPosition(p)
    batch.setMatrixAt(used, matrix)
    tint.setXYZW(used, r, g, b, alpha)
    if (seeds) phase.setX(used, seed)
    used++
  }
  function finish() {
    batch.visible = used > 0
    batch.count = used
    if (!used) return
    batch.instanceMatrix.needsUpdate = true
    tint.needsUpdate = true
    if (seeds) phase.needsUpdate = true
  }
  return { right, up, reset, push, finish, batch }
}

function sprites(parent: T.Object3D, tex: Maps, kind: 'Spark' | 'Glow' | 'Smoke' | 'SkyStar', count: number) {
  const art = texture(tex[kind])
  const smoke = kind === 'Smoke'
  const low =
    kind === 'Glow'
      ? new T.Vector4(1, 1, 1, 0)
      : smoke
        ? new T.Vector4(0.03, 0.008, 0.008, 0)
        : new T.Vector4(1, 0.3, 0.04, kind === 'SkyStar' ? 0.05 : 0.2)
  const high =
    kind === 'Glow'
      ? new T.Vector4(1, 1, 1, 1)
      : smoke
        ? new T.Vector4(0.16, 0.03, 0.02, 1)
        : kind === 'SkyStar'
          ? new T.Vector4(1.3, 1.17, 0.91, 0.6)
          : new T.Vector4(1.2, 1.08, 0.84, 0.8)
  const m = surface(
    spriteProgram(
      uv(),
      art,
      art,
      uniform(low),
      uniform(high),
      attribute('particleTint', 'vec4'),
      uniform(smoke ? 1 : 0),
    ),
  )
  return cards(parent, kind, count, smoke ? 2994 : 3100, m)
}

type Emitter =
  | 'gather'
  | 'motes'
  | 'orb'
  | 'rays'
  | 'embers'
  | 'smoke'
  | 'tear'
  | 'columnSmoke'
  | 'flow'
  | 'after'
  | 'float'
  | 'haze'
  | 'cinder'
interface Particle {
  src: Emitter
  clock: keyof Clock
  born: number
  life: number
  size: number
  p: T.Vector3
  v: T.Vector3
  angle: number
  spin: number
  stretch: number
  seed: number
}

// Integrate both zero-tangent keys in Pyroclast's emission taper. Every
// integer crossing is one new particle, including when seeking over the tail.
function emissionTime(index: number, rate: number, duration: number, end: number) {
  const n = (index + 1) / (rate * duration),
    span = end - 0.34
  if (n <= 0.34) return n * duration
  if (n > 0.34 + 0.5 * span) return Infinity
  let lo = 0,
    hi = 1
  for (let i = 0; i < 16; i++) {
    const u = 0.5 * (lo + hi)
    if (0.34 + span * (u - u ** 3 + 0.5 * u ** 4) < n) lo = u
    else hi = u
  }
  return duration * (0.34 + span * (lo + hi) * 0.5)
}

function scatter(timing: Timeline) {
  const rnd = random(17341)
  const range = (lo: number, hi: number) => lo + (hi - lo) * rnd()
  const bank: Particle[] = []
  function emit(
    src: Emitter,
    clock: keyof Clock,
    count: number,
    start: number,
    rate: number,
    minLife: number,
    maxLife: number,
    minSize: number,
    maxSize: number,
  ) {
    for (let i = 0; i < count; i++) {
      const born =
        start +
        (src === 'float'
          ? emissionTime(i, rate, 8, 0.79)
          : src === 'haze'
            ? emissionTime(i, rate, 7, 0.64)
            : rate > 0
              ? (i + 0.5) / rate
              : 0)
      if (!Number.isFinite(born)) break
      const life = range(minLife, maxLife),
        size = range(minSize, maxSize)
      const p = new T.Vector3(),
        v = new T.Vector3()
      const a = rnd() * TAU
      let angle = 0,
        spin = 0,
        stretch = 0
      function disc(radius: number, thick: number, y: number, speed: number, lift: number) {
        const r = radius * Math.sqrt(range((1 - thick) ** 2, 1))
        p.set(Math.cos(a) * r, y, Math.sin(a) * r)
        v.set(Math.cos(a) * speed, lift, Math.sin(a) * speed)
      }
      function sphere(radius: number, thick: number, y: number, speed: number) {
        const z = range(-1, 1),
          r = Math.sqrt(1 - z * z)
        v.set(Math.cos(a) * r, z, Math.sin(a) * r)
        p.copy(v).multiplyScalar(radius * Math.cbrt(range((1 - thick) ** 3, 1)))
        p.y += y
        v.multiplyScalar(speed)
      }
      switch (src) {
        case 'gather':
          sphere(0.9, 0.1, 0, range(-2.6, -1.6))
          stretch = 0.06
          break
        case 'motes':
          disc(24, 0.2, 62, 0, 6)
          break
        case 'orb':
          sphere(1.2 * 1.6, 1, 78 * (1 - sat(born / 0.26) ** 2), range(2, 7) * 1.6)
          break
        case 'rays':
        case 'tear': {
          const fire = src === 'rays'
          const r = Math.sqrt(rnd()),
            speed = fire ? range(130, 240) : range(110, 200)
          const slope = Math.atan(Math.tan((fire ? 82 : 75) * RAD) * r)
          p.set(3 * r * Math.cos(a), fire ? 1 : 2, 3 * r * Math.sin(a))
          v.set(Math.sin(slope) * Math.cos(a), Math.cos(slope), Math.sin(slope) * Math.sin(a)).multiplyScalar(
            speed,
          )
          stretch = 0.12
          break
        }
        case 'embers':
          sphere(14.4, 1, 3, range(14, 40))
          stretch = 0.04
          break
        case 'smoke':
        case 'columnSmoke':
          sphere(14.4, 1, src === 'smoke' ? 8 : 2, range(2, 5))
          v.y += 6
          angle = rnd() * TAU
          spin = range(-20, 20) * RAD
          break
        case 'flow':
          disc(10.3, 0.8, 1, range(5, 27), 134)
          stretch = 0.015
          break
        case 'after':
          p.set(range(-4.55, 4.55), range(0, 100), range(-4.55, 4.55))
          v.y = 9
          break
        case 'float':
          disc(19.2, 1, 0.4, 0, 4)
          break
        case 'haze':
          disc(14.4, 1, 2, 0, 3.5)
          angle = rnd() * TAU
          spin = range(-12, 12) * RAD
          break
        case 'cinder': {
          const r = Math.sqrt(rnd()),
            slope = 38 * RAD * r,
            speed = 4 * range(4, 11)
          p.set(1.4 * r * Math.cos(a), 0.08 - timing.target.y, 1.4 * r * Math.sin(a))
          v.set(Math.cos(a) * Math.sin(slope), Math.cos(slope), Math.sin(a) * Math.sin(slope)).multiplyScalar(
            speed,
          )
          stretch = 0.04
          break
        }
      }
      // Keep the sparks at the edge of their parent volumes.
      const spread =
        src === 'motes'
          ? timing.art.sealSpan
          : src === 'columnSmoke' || src === 'flow' || src === 'after'
            ? timing.art.plumeWidth
            : src === 'smoke' || src === 'embers'
              ? timing.art.fireball
              : 1
      p.x *= spread
      p.z *= spread
      v.x *= spread
      v.z *= spread
      const yaw = clock === 'fire' ? timing.rotations.dome : clock === 'jet' ? timing.rotations.plume : 0
      if (yaw) {
        p.applyAxisAngle(T.Object3D.DEFAULT_UP, yaw)
        v.applyAxisAngle(T.Object3D.DEFAULT_UP, yaw)
      }
      bank.push({ src, clock, born, life, size, p, v, angle, spin, stretch, seed: rnd() * TAU })
    }
  }
  const active = timing.land - timing.confirm
  emit('gather', 'cast', Math.floor(active * 34), 0, 34, 0.3, 0.45, 0.03, 0.06)
  emit('motes', 'cast', Math.floor(active * 40), 0, 40, 0.9, 1.6, 0.3, 0.7)
  emit('orb', 'fall', Math.floor(0.26 * 260), 0, 260, 0.2, 0.4, 0.48, 1.12)
  emit('rays', 'fire', 50, 0, 0, 0.18, 0.32, 0.7, 1.5)
  emit('embers', 'fire', 70, 0.05, 0, 0.8, 1.7, 0.25, 0.6)
  emit('smoke', 'fire', 7, 0.8, 0, 1.4, 2.2, 16, 26)
  emit('smoke', 'fire', 6, 1.05, 0, 1.4, 2.2, 16, 26)
  emit('tear', 'jet', 44, 0, 0, 0.18, 0.3, 0.7, 1.4)
  emit('flow', 'jet', 358, 0, 239, 0.36, 0.94, 0.095, 0.29)
  emit('columnSmoke', 'jet', 9, 0.06, 0, 1.4, 2.2, 17.28, 28.08)
  emit('columnSmoke', 'jet', 5, 0.5, 0, 1.4, 2.2, 17.28, 28.08)
  emit('after', 'jet', 70, 1.681, 0, 1.4, 2.8, 0.3, 0.7)
  emit('after', 'jet', 60, 1.881, 0, 1.4, 2.8, 0.3, 0.7)
  emit('float', 'pit', 352, 1, 44, 1.8, 3.2, 0.044, 0.158)
  emit('haze', 'pit', 18, 1.6, 2.5, 3, 4.5, 9, 16)
  emit('cinder', 'pit', 9, 0, 0, 0.25, 0.6, 0.16, 0.36)
  return bank
}

export function palmEnergy({ cast, fall }: Clock) {
  return (
    smooth(0, 0.2, cast) *
    (1 + 0.31 * smooth(1.44, 1.72, cast) + 0.07 * Math.sin(cast * 13)) *
    (1 - smooth(0, 0.26, fall))
  )
}

export function particles(root: T.Object3D, tex: Maps, timing: Timeline): Draw {
  const cinderHand = uniform(new T.Vector3())
  const cinderDrop = uniform(new T.Vector3())
  const quad = new T.PlaneGeometry(1, 1)
  const hand = mesh(root, 'Solar limb', 3005, quad, surface(coronaProgram(uv(), cinderHand)))
  const drop = mesh(root, 'Falling corona', 3005, quad, surface(coronaProgram(uv(), cinderDrop)))
  const spark = sprites(root, tex, 'Spark', 512)
  const smoke = sprites(root, tex, 'Smoke', 48)
  const glow = sprites(root, tex, 'Glow', 24)
  const star = sprites(root, tex, 'SkyStar', 12)
  const bank = scatter(timing)
  const batches = [spark, smoke, glow, star]
  const p = new T.Vector3(),
    v = new T.Vector3(),
    up = new T.Vector3(0, 1, 0)
  const handPos = new T.Vector3(),
    orbPos = new T.Vector3()
  function core(p: T.Vector3, amount: number, size: number) {
    glow.push(p, size, size, 0, amount, 3.6, 3.24, 2.52)
  }
  function red(p: T.Vector3, amount: number, size: number) {
    glow.push(p, size, size, 0, amount, 1.584, 0.14784, 0.04224)
  }
  function flash(p: T.Vector3, amount: number, size: number, roll: number, gain: number) {
    star.push(p, size, size, roll, amount, gain, gain, gain)
  }
  return (f, time) => {
    const { cast, fall, land, fire, jet } = time
    for (const batch of batches) batch.reset(f.camera)
    handPos.copy(f.bones.RightHand ?? f.hero).sub(timing.target)
    handPos.y += 0.12
    hand.visible = cast >= 0 && land < 0
    if (hand.visible) {
      const energy = palmEnergy(time)
      hand.position.copy(handPos)
      hand.quaternion.copy(f.camera.quaternion)
      hand.scale.setScalar(0.35 + 0.39 * energy)
      cinderHand.value.set(energy, cast, 0.14)
    }
    if (cast >= 0 && fire < 0.1) {
      const age = cast * 30
      for (let i = 0; i < 3; i++) {
        const serial = Math.floor(age) - i
        if (serial <= 0 || (fire >= 0 && (timing.land - timing.confirm) * 30 < serial)) continue
        const s = 0.65 + 0.1 * Math.sin(serial * 3.78)
        glow.push(handPos, s, s, 0, 0.49, 2.52, 0.756, 0.1008)
        if (age - serial < 2.4) core(handPos, 0.79, 0.2 + 0.04 * Math.sin(serial * 6.07))
      }
    }
    drop.visible = fall >= 0 && land < 0
    if (drop.visible) {
      const k = sat(fall / 0.26)
      const travel = smooth(0, 0.32, k)
      orbPos.set(0, 78 * (1 - k * k), 0)
      drop.position.copy(orbPos)
      drop.quaternion.copy(f.camera.quaternion)
      drop.scale.setScalar((9.4 + 3.4 * travel) * 1.6)
      cinderDrop.value.set(0.74 + 0.48 * travel, k * 0.26, k * 0.65)
      const age = fall * 40
      for (let i = 0; i < 4; i++) {
        const serial = Math.floor(age) - i
        if (serial <= 0 || age - serial >= 3.2) continue
        const wave = Math.sin(7.83 * serial)
        red(orbPos, 0.58, (16 + wave) * 1.6)
        core(orbPos, 0.46, (4.6 + 0.4 * wave) * 1.6)
        flash(orbPos, 0.2, (22 + 2 * wave) * 1.6, 0, 6)
        flash(orbPos, 0.29, (10 + wave) * 1.6, 0.25 * Math.PI, 6)
      }
    }
    if (fire >= 0 && fire < 0.16) {
      p.set(0, 1.5, 0)
      flash(p, 1 - fire / 0.07, 96, 0, 7)
      red(p, 1 - fire / 0.16, 57.6)
    }
    if (jet >= 0 && jet < 0.09) flash(p.set(0, 6, 0), 1 - jet / 0.09, 62.4, 0, 7)
    for (const row of bank) {
      const { src, clock, born, life, size, stretch, seed } = row
      const age = time[clock] - born
      if (age < 0 || age >= life) continue
      if (
        (src === 'motes' && fire >= 0.35) ||
        (src === 'gather' && fire >= 0.3) ||
        (src === 'orb' && land >= 0)
      )
        continue
      const u = age / life
      p.copy(row.p)
      v.copy(row.v)
      let alpha = 1 - sat((u - 0.6) / 0.4)
      if (src === 'cinder') {
        const drag = Math.exp(-1.5 * age),
          travel = (1 - drag) / 1.5,
          gravity = (1.3 * 9.81) / 1.5
        p.addScaledVector(v, travel).y -= gravity * (age - travel)
        v.multiplyScalar(drag).y -= gravity * (1 - drag)
        alpha = sat(2 - 2 * u)
      } else if (src === 'embers') {
        const drag = Math.exp(-1.2 * age)
        p.addScaledVector(v, (1 - drag) / 1.2)
        p.y -= 2.45 * age * age
        v.multiplyScalar(drag).y -= 4.9 * age
      } else p.addScaledVector(v, age)
      if (src === 'gather') {
        p.add(handPos)
        alpha = sat(u / 0.3) * sat((1 - u) / 0.7)
      } else if (src === 'motes') {
        p.applyAxisAngle(up, timing.rotations.tower)
        alpha = sat(u / 0.2) * sat((1 - u) / 0.8)
      } else if (src === 'orb') alpha = 1 - u
      else if (src === 'flow') {
        p.applyAxisAngle(up, age * 1.7)
        v.applyAxisAngle(up, age * 1.7)
        v.x += p.z * 1.7
        v.z -= p.x * 1.7
        p.x += Math.sin(age * 12 + seed) * 1.34
        p.z += Math.cos(age * 8.6 + seed) * 1.64
        alpha = sat((1 - u) / 0.3)
      } else if (src === 'after' || src === 'float') {
        const after = src === 'after'
        p.x += Math.sin(age * 3.6 + seed) * 1.18 + Math.cos(age * 1.8 + seed) * 0.8
        p.z += Math.cos(age * 2.2 + seed) * 1.5
        p.y += Math.sin(age * 5.9 + seed) * 0.55
        alpha = after
          ? sat(u / 0.1) * (1 - 0.2 * sat((u - 0.1) / 0.5)) * sat((1 - u) / 0.4)
          : sat(u / 0.15) * (1 - 0.3 * sat((u - 0.15) / 0.55)) * sat((1 - u) / 0.3)
      } else if (src === 'smoke' || src === 'columnSmoke' || src === 'haze') {
        const haze = src === 'haze'
        const w = size * (haze ? 0.5 + 0.9 * u : 0.6 + 0.7 * u)
        alpha = haze
          ? sat(u / 0.2) * (0.5 - 0.15 * sat((u - 0.2) / 0.4)) * sat((1 - u) / 0.4)
          : sat(u / 0.15) * (0.8 - 0.2 * sat((u - 0.15) / 0.45)) * sat((1 - u) / 0.4)
        smoke.push(
          p,
          w,
          w,
          row.angle + row.spin * age,
          alpha * timing.art.smokeOpacity,
          haze ? 0.74 : 1,
          0.97,
          1,
        )
        continue
      }
      let angle = 0,
        length = size
      if (stretch > 0) {
        const vx = v.dot(spark.right),
          vy = v.dot(spark.up)
        angle = Math.atan2(vy, vx)
        length = Math.max(
          size * 0.2,
          Math.hypot(vx, vy) * stretch + (src === 'gather' ? size * 0.2 : src === 'cinder' ? size * 2.2 : 0),
        )
        p.addScaledVector(spark.right, -0.33 * length * Math.cos(angle)).addScaledVector(
          spark.up,
          -0.33 * length * Math.sin(angle),
        )
      }
      const ray = src === 'rays' || src === 'tear'
      if (src === 'cinder') spark.push(p, length, size, angle, alpha, 1.568, 0.8576, 0.8072)
      else spark.push(p, length, size * (ray ? 0.81 : 1), angle, alpha * (ray ? 0.86 : 1), 4.5, 4.5, 4.5)
    }
    for (const batch of batches) batch.finish()
  }
}
