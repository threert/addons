import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { Cards } from './batch.ts'
import { particles, chroma, crater, strike } from './dust.ts'
import type { Layer } from './shared.ts'
import { V, Stage, clamp, point, random, smooth, travel, up } from './timeline.ts'
import type { Moment, Trace } from './timeline.ts'
import { landings } from './ground.ts'

import { Kind, groundRight, groundUp, tau, airDrag, sphere, curve, alpha, lightState } from './motion.ts'

type Rng = () => number
type Emit = (u: number, r: Rng, age: number, birth: number) => void
function stream(
  seed: number,
  age: number,
  end: number,
  rate: number,
  minLife: number,
  maxLife: number,
  emit: Emit,
) {
  const first = Math.max(1, Math.floor((age - maxLife) * rate) + 1)
  const last = Math.floor(Math.min(age, end) * rate + 0.00001)
  for (let j = first; j <= last; j++) {
    const rand = random(seed + 239 * j)
    const birth = j / rate,
      time = Math.max(0, age - birth),
      life = minLife + (maxLife - minLife) * rand()
    if (time < life) emit(time / life, rand, time, birth)
  }
}

export function emitters(layer: Layer, h: Host, trace: Trace, atlas: T.Texture) {
  const texture = N.texture(atlas),
    smp = N.sampler(texture),
    clock = N.uniform(0)
  const added = new Cards(layer, 4096, 'Ice and starlight', 200, particles, T.AdditiveBlending, texture, smp)
  const smoke = new Cards(layer, 640, 'Blue ash', 100, particles, T.NormalBlending, texture, smp)
  const wash = new Cards(layer, 4, 'Astral underpaint', 5, chroma, T.NormalBlending)
  const impact = new Cards(layer, 512, 'Pressure sparks', 107, strike, T.AdditiveBlending)
  const scars = new Cards(
    layer,
    80,
    'Eroding channels',
    10,
    crater,
    T.CustomBlending,
    texture,
    smp,
    clock,
    N.cameraPosition,
  )
  Object.assign(scars.mesh.material, { blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor })
  const lighting = lightState(h)
  const land = landings(layer, h, trace, added, smoke, impact, scars, lighting)
  const { top, right, outward, launch, scopeSize, riftRadius } = trace
  const sparkScale = h.params.riftSparks ?? 1
  const p = new V(),
    d = new V(),
    vel = new V(),
    star = new V(),
    origin = new V(),
    dir = new V()
  const core = trace.target.clone().addScaledVector(outward, -6)
  const shotLength = trace.fired - trace.epoch
  const arrive = trace.starts[Stage.Crack]! - trace.epoch
  const reveal = trace.starts[Stage.Reveal]! - trace.epoch

  function air(m: Moment, a: T.Vector3, w: number, height: number, strength: number, time: number) {
    const cam = m.f.camera
    dir.set(0, 0, -1).applyQuaternion(cam.quaternion)
    const depth = origin.copy(a).sub(cam.position).dot(dir)
    if (depth < cam.near) return
    w *= 1.12
    height *= 0.99
    const k = Math.min(
      1,
      (depth * Math.tan((cam.fov * Math.PI) / 360) * 1.16) / Math.max(0.001, w * 0.62, height),
    )
    origin.copy(a).addScaledVector(dir, 0.08 * height * k)
    wash.billboard(origin, 2 * w * k, 2 * height * k, 0, 0, strength * smooth(0.09, 0.48, k), time)
  }

  function paint(m: Moment) {
    const { t, age, target, anchor, stage } = m
    if (stage < Stage.Crack) {
      const size = 34 * scopeSize * (1.65 - 0.38 * smooth(0, 0.9, t))
      const enter = smooth(0, 0.19, t + trace.step)
      air(m, target, size, size, enter * 0.72, t)
      if (stage === Stage.Aim) air(m, anchor, 0.82, 0.76, enter * 0.77, t)
    } else if (stage < Stage.Rain) {
      const q = t - arrive,
        grow = smooth(0, 0.85, q)
      if (q < 1.38)
        air(
          m,
          target,
          riftRadius * (0.31 + 0.59 * grow),
          riftRadius * (0.31 + 0.42 * grow),
          0.72 * (1 - smooth(0.85, 1.38, q)),
          q,
        )
    } else if (stage < Stage.Done) {
      const amount = stage === Stage.Close ? 1 - smooth(0, 1.6, age) : smooth(0.14, 1, age)
      p.copy(trace.ground).addScaledVector(up, 0.1)
      wash.plane(p, groundRight, groundUp, 73.44, 73.44 * 0.84, 0, 0, 0.68 * amount, t - arrive)
    }
  }

  function aim(m: Moment) {
    const { anchor, target, charge, t } = m
    const r = t + trace.step
    if (t < shotLength + 0.3) {
      stream(109, r, shotLength, 10, 0.22, 0.34, (u, rand) => {
        const size = (0.42 + 0.2 * rand()) * curve(u, 0.5, 0.4, 1, 0.6)
        added.billboard(anchor, size, size, 0, Kind.Star, alpha(u, 0, 0.3, 1, 0), 2.6)
      })
      stream(710, r, shotLength, 7, 0.3, 0.42, (u, rand) => {
        const size = 0.36 + 0.14 * rand()
        added.billboard(anchor, size, size, 0, Kind.Ice, alpha(u, 0, 0.3, 0.5, 0))
      })
      stream(974, r, shotLength, 24, 0.3, 0.5, (u, rand, age) => {
        sphere(d, rand(), rand() * tau).applyAxisAngle(outward, age * 2)
        const radius = 0.35 + 0.15 * rand() - 1.4 * age
        p.copy(anchor).addScaledVector(d, radius)
        vel
          .copy(d)
          .multiplyScalar(-1.4)
          .addScaledVector(dir.crossVectors(outward, d), radius * 2)
        const size = 0.02 + 0.02 * rand(),
          length = size * 1.5 + vel.length() * 0.06
        added.line(p, vel.normalize(), length, size, Kind.Spark, alpha(u, 0, 0.3, 1, 0.6), -0.35)
      })
      if (t < shotLength) lighting.lamp(anchor, 4, 2.4 * curve((r * 2) % 1, 0.7, 0.5, 1, 0.7))
    }
    if (t > arrive + 0.35) return
    const scale = 34 * scopeSize * (1.35 - 0.35 * charge)
    stream(119, r, arrive, 7, 0.3, 0.45, (u, rand) => {
      const size = scale * (0.75 + 0.25 * rand()) * curve(u, 0.6, 0.4, 1, 0.7)
      added.billboard(target, size, size, 0, Kind.Star, alpha(u, 0, 0.3, 0.9, 0), 2.2)
    })
    // The distant marker advances more slowly than the hand emitters. The
    // contraction radius and successive RingIn births give its local clock.
    const markTime = (dt: number) => 0.616 * dt - 0.232 * Math.max(0, dt - shotLength - 0.17)
    const ringAge = markTime(r)
    const last = markTime(arrive)
    for (let i = 0; i < 2; i++) {
      const rate = i ? 2.2 : 1.6,
        life = i ? 0.8 : 1.1
      for (let j = 0; j <= Math.floor(Math.min(ringAge, last) * rate); j++) {
        const age = ringAge - j / rate,
          u = age / life
        if (u >= 1) continue
        const size = scale * (i ? 0.55 * (1.5 - 0.7 * u) : 1)
        const opacity = i ? alpha(u, 0, 0.3, 0.6, 0) : 0.75 * clamp(Math.min(u, 1 - u) * 5)
        added.plane(target, right, top, size, size, j * 1.541 + age * (i ? -2 : 0.97), Kind.Ring, opacity)
      }
    }
  }

  function muzzle(age: number) {
    const at = launch.from
    if (age < 0.14) {
      const u = age / 0.14,
        w = 2.6 * curve(u, 0.4, 0.25, 1, 0.3)
      added.billboard(at, w, w, 0, Kind.Star, clamp(2 - 2 * u), 3.4)
    }
    if (age < 0.2) added.billboard(at, 1.78, 1.78, 0, Kind.Ice, 0.9 * (1 - age / 0.2))
    if (age < 0.3) {
      const w = 2.4 * (0.2 + (0.8 * age) / 0.3)
      added.plane(at, right, top, w, w, 0, Kind.Shock, 1 - age / 0.3)
    }
    lighting.lamp(at, 8, 7 * (1 - age / 0.25))
    const rng = random(896)
    for (let i = 0; i < 28; i++) {
      const a = rng() * tau,
        rad = Math.sqrt(rng()),
        speed = 4 + 7 * rng(),
        life = 0.25 + 0.25 * rng(),
        size = 0.03 + 0.04 * rng()
      const u = age / life
      if (u >= 1) continue
      d.copy(right).multiplyScalar(Math.cos(a)).addScaledVector(top, Math.sin(a))
      vel
        .copy(outward)
        .addScaledVector(d, rad * 0.44523)
        .normalize()
      p.copy(at)
        .addScaledVector(d, rad * 0.1)
        .addScaledVector(vel, speed * airDrag(age, 2))
      added.line(
        p,
        vel,
        1.5 * size + 0.05 * speed * Math.exp(-age * 2),
        size,
        Kind.Spark,
        alpha(u, 1, 0.6, 0.8, 0),
        -0.35,
      )
    }
  }

  function launchStar(m: Moment) {
    const since = m.t - shotLength
    if (since < 0 || m.t >= arrive + 0.9) return
    if (since < 0.5) muzzle(since + trace.step)
    const x = travel(clamp(since / 0.9)),
      scale = 1 + 13 * x
    point(launch, x, star)
    const r = since,
      end = arrive - shotLength
    stream(315, r, end, 26, 0.09, 0.15, (u, rand) => {
      const w = (1.5 + 0.8 * rand()) * scale
      added.billboard(star, w, w, 0, Kind.Star, alpha(u, 0.7, 0.4, 1, 0), 3.6)
    })
    stream(316, r, end, 20, 0.1, 0.16, (u, rand) => {
      const w = (0.4 + 0.15 * rand()) * scale
      added.billboard(star, w, w, 0, Kind.Heart, alpha(u, 0.7, 0.4, 1, 0))
    })
    stream(317, r, end, 14, 0.2, 0.3, (u, rand) => {
      const w = (1.6 + 0.5 * rand()) * scale
      added.billboard(star, w, w, 0, Kind.Soft, alpha(u, 0, 0.3, 0.6, 0))
    })
    stream(318, r, end, 50, 0.6, 1.2, (u, rand, age, birth) => {
      // World-space specks keep their emission positions while the system's
      // current transform still scales their size as the star recedes.
      const s = travel(clamp(birth / 0.9)),
        k = 1 + 13 * s
      point(launch, s, p)
      sphere(d, rand(), rand() * tau)
      p.addScaledVector(d, k * (0.25 * rand() + (0.1 + 0.5 * rand()) * age))
      p.addScaledVector(top, 0.35 * k * Math.sin(7 * age + rand() * tau) * age)
      const w = (0.03 + 0.05 * rand()) * scale * curve(u, 1, 0.6, 0.8, 0)
      added.billboard(
        p,
        w,
        w,
        0,
        Kind.Ice,
        u < 0.1 ? 10 * u : u < 0.7 ? 1 - 0.5 * (u - 0.1) : (0.7 * (1 - u)) / 0.3,
      )
    })
    if (since < end) lighting.lamp(star, 9, 5 * curve((since / 0.4) % 1, 0.8, 0.5, 1, 0.8))
  }

  function hit(m: Moment) {
    const { stage, target } = m
    if (stage < Stage.Crack || stage >= Stage.Reveal) return
    const age = m.t - arrive + trace.step
    if (age < 0.22) {
      const u = age / 0.22,
        w = riftRadius * 1.5 * curve(u, 0.3, 0.2, 1, 0.35)
      added.billboard(target, w, w, 0, Kind.Star, clamp(2 - 2 * u), 3.4)
    }
    if (age < 0.4)
      added.billboard(target, 1.3 * riftRadius, 1.3 * riftRadius, 0, Kind.Soft, 0.9 * (1 - age / 0.4))
    const scale =
      riftRadius *
      (stage === Stage.Crack ? (0.11 + 0.22 * clamp(m.age / 0.85)) * (1 + 0.2 * Math.sin(m.clock * 47)) : 0.5)
    if (stage === Stage.Black || stage === Stage.Invert)
      added.billboard(core, scale * 0.9, scale * 0.9, 0, Kind.Heart, 0.85)
    stream(225, age, age, 24, 0.08, 0.14, (u, rand) => {
      const w = scale * (0.36 + 0.14 * rand())
      added.billboard(core, w, w, 0, Kind.Heart, alpha(u, 0.7, 0.4, 1, 0))
    })
    stream(226, age, age, 14, 0.2, 0.3, (u, rand) => {
      const w = scale * (1.5 + 0.5 * rand())
      added.billboard(core, w, w, 0, Kind.Soft, alpha(u, 0, 0.3, 0.7, 0))
    })
    stream(227, age, age, 18, 0.08, 0.14, (u, rand) => {
      const w = scale * (1.2 + 0.7 * rand())
      added.billboard(core, w, w, 0, Kind.Star, alpha(u, 0.6, 0.4, 1, 0), 3.6)
    })
  }

  function burst(age: number) {
    if (age < 0 || age > 3.2) return
    if (age < 0.4)
      added.billboard(trace.target, 3 * riftRadius, 3 * riftRadius, 0, Kind.Soft, 0.55 * (1 - age / 0.4))
    if (age < 0.8) {
      const rand = random(8617)
      for (let i = 0; i < Math.round(160 * sparkScale); i++) {
        const a = rand() * tau,
          r = 0.9 * (0.75 + 0.25 * rand()),
          speed = 1 + 2.2 * rand(),
          u = age / (0.35 + 0.45 * rand()),
          size = riftRadius * (0.012 + 0.018 * rand())
        if (u >= 1) continue
        d.copy(right).multiplyScalar(Math.cos(a)).addScaledVector(top, Math.sin(a))
        p.copy(trace.target).addScaledVector(d, riftRadius * (r + speed * airDrag(age, 1.6)))
        added.line(
          p,
          d,
          2.5 * size + 0.05 * speed * Math.exp(-age * 1.6) * riftRadius,
          size,
          Kind.Spark,
          alpha(u, 1, 0.5, 0.8, 0),
          -0.35,
        )
      }
    }
    const rand = random(4759)
    for (let i = 0; i < Math.round(220 * sparkScale); i++) {
      const a = rand() * tau,
        r = 0.65 + 0.35 * rand(),
        speed = 0.03 + 0.22 * rand(),
        u = age / (1.6 + 1.6 * rand()),
        size = riftRadius * (0.006 + 0.01 * rand())
      if (u >= 1) continue
      d.copy(right).multiplyScalar(Math.cos(a)).addScaledVector(top, Math.sin(a))
      p.copy(trace.target)
        .addScaledVector(d, riftRadius * (r + speed * age))
        .addScaledVector(outward, 0.05 * riftRadius * Math.sin(a * 67 + age * 1.4))
      const w = size * curve(u, 1, 0.6, 0.8, 0)
      const opacity =
        u < 0.1
          ? u * 10
          : u < 0.3
            ? 1 - 3.5 * (u - 0.1)
            : u < 0.5
              ? 0.3 + 3.5 * (u - 0.3)
              : u < 0.7
                ? 1 - 3 * (u - 0.5)
                : (0.4 * (1 - u)) / 0.3
      added.billboard(p, w, w, 0, Kind.Ice, opacity)
    }
  }

  return (m: Moment) => {
    clock.value = m.clock
    lighting.clear()
    paint(m)
    aim(m)
    launchStar(m)
    hit(m)
    if (m.t >= reveal) burst(m.t - reveal + trace.step)
    land(m)
    for (const batch of [added, smoke, wash, impact, scars]) batch.commit()
  }
}
