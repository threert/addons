import * as T from 'three/webgpu'
import type { Host } from '../../stage/cast.ts'
import { System, curve } from './emitters.ts'
import { clamp, rand, sat, tau, V, type Shot } from './motion.ts'
import type { Layers, RGB } from './layers.ts'

const fade = [0, 1, 1, 0],
  flash = [0, 1, 0.5, 1, 1, 0],
  sparks = [0, 1, 0.6, 1, 1, 0]
const steady = [0, 1, 1, 1],
  shrink = [0, 1, 0.75, 1, 1, 0],
  thin = [0, 1, 1, 0.05]
const length = [0, 0.4, 0.3, 1, 1, 1.1],
  large = [0, 0.35, 0.25, 1, 1, 1.15]
const arcs = [0, 1, 0.7, 1, 1, 0],
  quick = [0, 1, 0.4, 0.8, 1, 0]
const lightning: RGB = [0.31, 0.84, 1],
  core: RGB = [0.6964, 0.9296, 1],
  ice: RGB = [0.2, 0.72, 1]
const warm: RGB = [1, 0.8, 0.6],
  cold: RGB = [0.3, 0.72, 1],
  burn = [0, 0.3, 0.08, 1, 1, 0]
const axisY = new V(0, 1, 0),
  axisX = new V(1, 0, 0)
const identity = new T.Quaternion(),
  ground = new T.Quaternion().setFromAxisAngle(axisX, -Math.PI * 0.5)
const normal = new T.Quaternion().setFromAxisAngle(axisX, Math.PI * 0.5)

function droneHit(seed: number) {
  return new System(seed, [
    {
      kind: 'cross',
      life: 0.13,
      size: 0.3,
      height: 5.5,
      angle: [38, 52],
      grow: thin,
      growY: length,
      alpha: flash,
    },
    {
      kind: 'cross',
      life: 0.13,
      size: 0.3,
      height: 5.5,
      angle: [-52, -38],
      grow: thin,
      growY: length,
      alpha: flash,
    },
    { kind: 'pop', life: 0.08, size: 2.6, alpha: fade },
    { kind: 'ripple', life: 0.2, size: 4.2, grow: [0, 0.15, 0.4, 0.8, 1, 1], alpha: [0, 1, 0.5, 0.7, 1, 0] },
    {
      kind: 'spark',
      count: 20,
      life: [0.2, 0.42],
      size: [0.05, 0.11],
      speed: [10, 28],
      sphere: 0.25,
      drag: 3,
      gravity: 0.5,
      stretch: [3.5, 0.05],
      alpha: sparks,
    },
    {
      kind: 'plate',
      count: 4,
      life: [0.6, 1.1],
      size: 0.3,
      height: 0.08,
      depth: 0.2,
      speed: [4, 10],
      sphere: 0.4,
      gravity: 1.3,
      tumble: 420,
      grow: shrink,
      alpha: steady,
    },
  ])
}

function droneKill(seed: number) {
  return new System(seed, [
    {
      kind: 'wreck',
      count: 8,
      life: [1, 1.8],
      size: [2.2, 3.6],
      speed: [0.8, 3],
      sphere: 0.8,
      drag: 1.5,
      angle: [0, 360],
      spin: [-25, 25],
      grow: [0, 0.5, 1, 1.6],
      alpha: [0, 0, 0.1, 0.6, 1, 0],
    },
    {
      kind: 'fire',
      count: 7,
      life: [0.3, 0.55],
      size: [1.6, 2.8],
      speed: [0.5, 3],
      sphere: 0.5,
      angle: [0, 360],
      grow: [0, 0.5, 1, 1.3],
      alpha: [0, 1, 0.2, 0.9, 1, 0],
    },
    {
      kind: 'shock',
      life: 0.4,
      size: 8,
      grow: [0, 0.1, 0.35, 0.75, 1, 1],
      alpha: [0, 1, 0.6, 0.8, 1, 0],
      custom: [0, 0, 0.4, 0.1, 1, 0.95],
    },
    { kind: 'warm', life: 0.14, size: 4.5, grow: [0, 0.3, 0.25, 1, 1, 0.6], alpha: quick },
    {
      kind: 'plate',
      count: 16,
      life: [1, 1.9],
      size: 0.5,
      height: 0.12,
      depth: 0.35,
      speed: [5, 15],
      sphere: 0.6,
      gravity: 1.3,
      drag: 0.3,
      tumble: 420,
      grow: shrink,
      alpha: steady,
    },
    {
      kind: 'embers',
      count: 40,
      life: [0.3, 0.8],
      size: [0.05, 0.12],
      speed: [8, 22],
      sphere: 0.3,
      drag: 2,
      gravity: 0.8,
      stretch: [2.5, 0.05],
      alpha: sparks,
    },
    { kind: 'arc', count: 3, life: [0.07, 0.13], size: [2.2, 3.4], angle: [0, 360], alpha: arcs },
    {
      kind: 'arc',
      count: 3,
      life: [0.07, 0.13],
      size: [2.2, 3.4],
      angle: [0, 360],
      delay: 0.08,
      alpha: arcs,
    },
    {
      kind: 'kill',
      count: 2,
      life: 0.2,
      size: 0.5,
      height: 13,
      angle: [40, 50],
      grow: thin,
      growY: large,
      alpha: flash,
    },
    {
      kind: 'kill',
      count: 2,
      life: 0.2,
      size: 0.5,
      height: 13,
      angle: [-50, -40],
      grow: thin,
      growY: large,
      alpha: flash,
    },
    { kind: 'flare', life: 0.22, size: 9, grow: [0, 0.3, 0.2, 1, 1, 0.4], alpha: quick },
    { kind: 'warm', life: 0.09, size: 7, alpha: fade },
    {
      kind: 'embers',
      count: 34,
      life: [0.25, 0.5],
      size: [0.07, 0.16],
      speed: [22, 46],
      sphere: 0.3,
      drag: 3,
      stretch: [5, 0.06],
      alpha: sparks,
    },
  ])
}

function groundBurst(seed: number) {
  return new System(seed, [
    {
      kind: 'spark',
      count: 9,
      life: [0.25, 0.6],
      size: [0.04, 0.09],
      speed: [4, 11],
      sphere: 0.35,
      cone: 38,
      drag: 1.5,
      gravity: 1.3,
      stretch: [2.2, 0.04],
      alpha: flash,
      color: ice,
    },
    {
      kind: 'glint',
      life: 0.2,
      size: 3.2,
      tilt: [90, 0, 0],
      gain: 0.5,
      grow: [0, 0.4, 0.3, 1, 1, 1.2],
      alpha: [0, 0.55, 1, 0],
      color: ice,
    },
  ])
}

function hash(k: number) {
  const n = Math.imul(k, 747796405) + 2891336453
  return (Math.imul(n ^ (n >>> 16), 2246822519) & 65535) / 65536
}

const p = new V(),
  o = new V(),
  view = new V(),
  dir = new V(),
  side = new V(),
  cross = new V()
const basis = new T.Matrix4(),
  q = new T.Quaternion()
function front(
  layers: Layers,
  eye: T.Vector3,
  cam: T.Quaternion,
  point: T.Vector3,
  u: number,
  seed: number,
  scale: number,
) {
  if (u < 0 || u >= 1) return
  view.subVectors(eye, point)
  const d = view.length(),
    fade = 1 - u,
    flash = Math.exp(-u * 8.4)
  if (d < 0.68) return
  view.divideScalar(d)
  o.copy(point).addScaledVector(view, Math.min(0.23, d * 0.016))
  layers.batch.front.add(o, cam, 2.8 * (0.51 + 0.49 * flash) * scale, 1, flash * fade * 3.7, core)
  for (let i = 0; i < 14; i++) {
    const k = seed + i * 37,
      h = hash(k),
      g = hash(k + 1),
      b = hash(k + 2)
    const a = i * 2.4 + g * 0.71
    dir.set(Math.cos(a), g * 1.3, -Math.sin(a)).normalize()
    const extent = 2.5 * (0.26 + 0.83 * b) * scale
    const len = extent * 0.17 * (1 - 0.72 * u)
    p.copy(o).addScaledVector(dir, extent * u * (1.68 - 0.68 * u) + len * 0.5)
    p.y -= 0.41 * u * u
    side.crossVectors(view, dir).normalize()
    cross.crossVectors(dir, side)
    q.setFromRotationMatrix(basis.makeBasis(dir, side, cross))
    layers.batch.streak.add(
      p,
      q,
      len,
      1,
      (1.1 + g * 5.3) * fade * fade * 1.15,
      lightning,
      2 * (0.042 + 0.055 * h) * scale,
    )
  }
}

type Light = (point: T.Vector3, color: RGB, power: number, range: number) => void
interface Strike {
  time: number
  point: T.Vector3
  contact: T.Vector3
  kind: 'kill' | 'hit' | 'pulse'
  scale: number
  particles?: System
  front: number
}
interface Scar {
  time: number
  point: T.Vector3
  angle: T.Quaternion
  radius: number
  seed: number
  particles?: System
}

export function feedback(h: Host, shots: Shot[]) {
  // Art scale affects only visible bursts. Resolve hits, releases and
  // ground contact against the original unscaled geometry.
  const burstScale = h.params.burstScale ?? 1
  const hits: Strike[] = [],
    scars: Scar[] = []
  const last = new Map<number, number>()
  const killed = new Set<number>()
  let serial = 0,
    sparkTime = -Infinity
  const random = rand(71111)
  function scar(time: number, on: T.Vector3, radius: number) {
    const point = on.clone().setY(0.04)
    if (scars.some(s => time - s.time <= 0.35 && point.distanceToSquared(s.point) < (0.4 * radius) ** 2))
      return
    const angle = new T.Quaternion().setFromAxisAngle(axisY, random() * tau).multiply(ground)
    const particles = time - sparkTime > 0.06 ? groundBurst(scars.length + 39518) : undefined
    if (particles) sparkTime = time
    scars.push({ time, point, angle, radius, seed: random(), particles })
  }
  const drones = Object.keys(h.samples[0].marks).filter(k => /^drone\d+$/.test(k))
  const ordered = [...shots].sort((a, b) => a.hit - b.hit)
  const finished = new Set<number>()
  const baseScale = 1.35,
    reach = 2.5 + 1.7 * baseScale
  for (const shot of ordered) {
    const time = shot.hit,
      id = shot.target.id
    const contact = shot.target.sample(time, new V())
    const at = h.at(time),
      from = at.marks.view ?? at.hero
    const prev = h.at(time - 1 / 60).marks,
      before = h.at(time - 2 / 60).marks
    let damaged = false
    function drone(key: number, point: T.Vector3, kill: boolean) {
      if (killed.has(key)) return
      damaged = true
      if (kill) killed.add(key)
      else if (time - (last.get(key) ?? -Infinity) < 0.07) return
      last.set(key, time)
      const seed = shot.id + 127371 + key * 43
      const particles = kill ? droneKill(seed) : droneHit(seed)
      const scale = baseScale * 0.48 * clamp(from.distanceTo(point) * 0.035, 1, 5)
      hits.push({ time, point, contact, kind: kill ? 'kill' : 'hit', particles, scale, front: 0 })
    }
    if (!drones.length) drone(id, shot.impact, time === shot.target.release)
    for (const name of drones) {
      const current = at.marks[name],
        old = prev[name]
      const point = current ?? old
      if (!point || point.distanceToSquared(contact) > reach * reach) continue
      const key = Number(name.slice(5))
      if (current) drone(key, current, false)
      else {
        const where =
          point.distanceToSquared(contact) < 0.1
            ? shot.impact
            : before[name]
              ? point.clone().multiplyScalar(2).sub(before[name])
              : point
        drone(key, where, true)
      }
    }
    const skip =
      hits.some(s => s.front && time - s.time < 0.075 && s.contact.distanceToSquared(contact) < 1.25 ** 2) ||
      hits.filter(s => s.front && s.time === time).length >= 4
    if (damaged && !skip)
      hits.push({ time, point: shot.impact, contact, kind: 'pulse', scale: 1, front: (++serial * 17) % 971 })
    if (contact.y <= 5) scar(time, contact, 2.4)
    if (time === shot.target.release && !finished.has(id)) {
      if (contact.y <= 45) scar(time, contact, 4.6)
      finished.add(id)
    }
  }
  const draw = (layers: Layers, cam: T.Quaternion, eye: T.Vector3, time: number, light: Light) => {
    for (const event of hits) {
      const age = time - event.time
      if (age < -0.000001 || age > 1.9) continue
      const kill = event.kind === 'kill'
      event.particles?.draw(layers, cam, age + 1 / 60, event.point, normal, event.scale * burstScale)
      if (event.front)
        front(layers, eye, cam, event.contact, Math.max(age, 0) / 0.54, event.front, burstScale)
      if (kill) light(event.point, warm, 30 * 0.68 * curve(burn, sat(age / 0.45), true), 26)
      else if (event.particles) light(event.point, cold, 12 * 0.68 * (1 - sat(age / 0.16)), 12)
    }
    for (const s of scars) {
      const age = time - s.time
      if (age < 0 || age >= 3.6) continue
      layers.batch.scar.add(s.point, s.angle, s.radius * 2, 1, 1, [age, s.seed, 0])
      s.particles?.draw(layers, cam, age + 1 / 60, s.point, identity, clamp(s.radius * 0.45, 0.6, 4))
    }
  }
  return { draw, hits }
}
