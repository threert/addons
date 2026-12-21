import * as T from 'three/webgpu'
import type { Frame, Host } from '../../stage/cast.ts'
import { anchor, clamp, mix, Path, rad, rand, sat, smooth, tau, V, type Lock, type Shot } from './motion.ts'
import { bullet, burst, channel, curve, impact, reticle, spawn } from './emitters.ts'
import { feedback } from './feedback.ts'
import type { Layers, RGB } from './layers.ts'

const up = new V(0, 1, 0),
  zero = new V(),
  axis = new V(0, 0, 1)
const turn = new T.Quaternion(),
  eye = new V(),
  direction = new V(),
  temp = new V()
const orientation = new T.Quaternion(),
  cam = new T.Quaternion(),
  rotation = new T.Quaternion()
const basis = new T.Matrix4()
const face = (a: T.Vector3, b: T.Vector3) => new T.Quaternion().setFromRotationMatrix(basis.lookAt(a, b, up))
const ice: RGB = [0.3, 0.65, 1],
  hitColor: RGB = [0.3, 0.6, 1],
  ringLight: RGB = [0.35, 0.7, 1]
const glowIn = [0, 0.3, 0.12, 1, 1, 0],
  glowLoop = [0, 0.75, 0.3, 1, 0.6, 0.8, 1, 0.75],
  glowHit = [0, 0.4, 0.1, 1, 1, 0]

export function cast(h: Host, layers: Layers, locks: Lock[], shots: Shot[]) {
  const reticleSize = h.params.reticleSize ?? 1
  const burstScale = h.params.burstScale ?? 1
  const first = h.at(0),
    last = h.at(h.release)
  const hands = new Path(),
    palm = new V()
  for (const sample of h.samples) hands.add(sample.t, anchor(sample))
  const initial = anchor(first),
    finale = anchor(last)
  const begin = burst(150156, 1),
    end = burst(132742, 1.5),
    hand = channel(602316, h.release * 0.5 - 1e-5)
  const startQ = face(zero, first.forward),
    endQ = face(zero, last.forward)
  const marks = locks.map(m => ({
    lock: m,
    blips: reticle(4409 + m.id, Math.min(h.duration, m.release) - m.start),
    seed: rand(m.id + 912)() * 10,
    point: new V(),
  }))
  const volley = shots.map(s => {
    const assembly = 3598 + s.id * 28
    const base = s.id * 247 + 767
    const from = h.at(s.hit).marks.view ?? h.at(s.hit).hero
    return {
      shot: s,
      pop: spawn(assembly),
      body: bullet(base + 1, s.hit - s.birth),
      strike: impact(base + 2, s.big),
      hitQ: face(s.impact, from),
    }
  })
  const world = feedback(h, shots)
  const batch = layers.batch
  const lamps = h.state?.lamps.value.elements,
    colors = h.state?.colors.value.elements
  const state = h.state
  const original = state && {
    lamps: state.lamps.value.clone(),
    colors: state.colors.value.clone(),
    target: state.target.value.clone(),
    charge: state.charge.value,
  }
  let lampIndex = 0,
    halfFov = 0,
    near = 0
  const pos = new V(),
    velocity = new V(),
    airPos = new V()
  const fixed = new T.Quaternion()

  function light(p: T.Vector3, c: RGB, power: number, range: number) {
    if (!lamps || !colors || lampIndex >= 4 || power < 0.001) return
    const base = lampIndex++ * 4
    p.toArray(lamps, base)
    lamps[base + 3] = 1 / (range * range)
    for (let i = 0; i < 3; i++) colors[base + i] = power * c[i] * c[i]
  }
  function air(p: T.Vector3, x: number, y: number, strength: number, t: number) {
    if (strength < 0.005) return
    const depth = temp.subVectors(p, eye).dot(direction)
    if (depth <= near) return
    const width = x * 1.12,
      height = y * 0.99
    const k = Math.min(1, (depth * halfFov * 1.16) / Math.max(0.001, width * 0.62, height))
    airPos.copy(p).addScaledVector(direction, 0.08 * height * k)
    batch.wash.add(
      airPos,
      cam,
      2 * width * k,
      0.385 * sat(strength) * smooth(0.09, 0.48, k),
      1,
      [t, 0, 0],
      2 * height * k,
    )
  }

  return {
    strikes: world.hits,
    draw(f: Frame) {
      const t = f.t,
        released = Math.abs(t - h.release) < 1e-6 ? 0 : t - h.release
      const camera = f.camera
      camera.getWorldPosition(eye)
      camera.getWorldQuaternion(cam)
      camera.getWorldDirection(direction)
      halfFov = Math.tan(camera.getEffectiveFOV() * rad * 0.5)
      near = camera.near
      lampIndex = 0
      if (state) {
        colors.fill(0)
        lamps.fill(0)
        state.charge.value = 0
      }
      layers.begin(t)
      if (t > 0 && released < 0.7) {
        const p = hands.sample(t, palm)
        orientation.setFromRotationMatrix(basis.lookAt(zero, f.forward, up))
        const power = 4.5 * 0.68 * curve(glowLoop, (t * 2) % 1, true) * (1 - sat(released / 0.25))
        const onset = 9 * curve(glowIn, sat(t / 0.4), true)
        const release = released >= 0 && locks.length ? 13.5 * curve(glowIn, sat(released / 0.4), true) : 0
        if (state) {
          state.target.value.copy(p)
          state.charge.value = (onset + power + release) * 0.24
        }
        light(initial, ringLight, onset, 9)
        light(p, ice, power, 7)
        light(finale, ringLight, release, 9)
        begin.draw(layers, cam, t, initial, startQ)
        // Looping systems in the take advance every other 60 Hz tick.
        // The 2 Hz hand emitter opens one visible ping per recorded second.
        if (released < 0.6) hand.draw(layers, cam, t * 0.5, p, orientation)
        if (locks.length) end.draw(layers, cam, released, finale, endQ)
        air(p, 0.95, 0.72, 0.74 * smooth(0, 0.19, t) * (1 - smooth(0, 0.24, released)), t)
      }

      // Lock-on geometry is world anchored, with camera-space size bounds.
      for (const { lock, point, blips, seed } of marks) {
        const elapsed = t - lock.start,
          tail = t - lock.release
        if (elapsed < -0.000001 || tail > 0.35) continue
        const age = elapsed + 1 / 60,
          r = tail < 0 ? 0 : sat((tail + 1 / 60) / 0.3)
        lock.sample(t + 1 / 60, point)
        const depth = Math.max(0.1, temp.subVectors(point, eye).dot(direction))
        const height = 2 * depth * halfFov
        const size = clamp(7 * 0.7, 0.085 * 0.79 * height, 0.45 * height) * reticleSize
        const k = sat(age / 0.32),
          u = (1 - k) ** 3,
          since = age - 0.32
        const scale = mix(1, 2.12, u) * mix(1, 1.29, 1 - (1 - r) ** 2)
        const alpha = sat(k * 2.5) * (1 - r)
        let bright = 1
        if (since >= 0) {
          bright += 1.25 * Math.exp((-since / 0.28) * 3)
          bright *=
            1 - 0.18 * (0.5 + 0.5 * Math.sin((age + seed) * 23)) * (0.5 + 0.5 * Math.sin((age + seed) * 7.3))
        }
        if (tail >= 0) bright *= mix(1.38, 1, r)
        const pulse = since < 0 ? 1 : 1 + 0.06 * Math.sin(since * 1.6 * tau)
        rotation.copy(cam).multiply(turn.setFromAxisAngle(axis, (u * 200 + Math.max(since, 0) * 55) * rad))
        batch.ring.add(point, rotation, size * scale, alpha, bright)
        rotation.copy(cam).multiply(turn.setFromAxisAngle(axis, -u * 135 * rad))
        batch.corners.add(point, rotation, size * 0.62 * mix(scale, 1, 0.35) * pulse, alpha, bright)
        if (since >= 0) batch.dot.add(point, cam, size * 0.45 * sat(since / 0.1 + 0.001), alpha, bright)
        blips.draw(layers, cam, age, point, cam, size)
        air(point, 0.87 * size, 0.87 * size, 0.8 * smooth(0, 0.32, age) * (1 - smooth(0, 1, r)), age)
      }

      for (const { shot, pop, body, strike, hitQ } of volley) {
        const age = t - shot.birth,
          since = t - shot.hit
        if (age < -0.000001 || since > 1.3) continue
        pop.draw(layers, cam, age + 1 / 60, shot.start, fixed, 0.42)
        if (since < -0.000001) {
          const scale = shot.pose(t, pos, velocity)
          if (age >= shot.hover && velocity.lengthSq() > 1e-6)
            rotation.setFromRotationMatrix(basis.lookAt(zero, velocity, up))
          else rotation.copy(shot.spin)
          body.draw(layers, cam, (age + 1 / 60) * 0.5, pos, rotation, scale)
        } else {
          strike.draw(layers, cam, since + 1 / 60, shot.impact, hitQ, shot.endScale * 0.81 * burstScale)
          if (shot.big) light(shot.impact, hitColor, 0.68 * 16 * curve(glowHit, sat(since / 0.4), true), 16)
        }
      }
      world.draw(layers, cam, eye, t, light)
      layers.commit()
    },
    dispose() {
      if (state && original) {
        state.lamps.value.copy(original.lamps)
        state.colors.value.copy(original.colors)
        state.target.value.copy(original.target)
        state.charge.value = original.charge
      }
    },
  }
}
