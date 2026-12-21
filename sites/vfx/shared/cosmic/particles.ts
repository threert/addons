import * as T from 'three/webgpu'
import {
  cameraPosition,
  mix,
  normalWorld,
  positionView,
  positionWorld,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { locate, type Path } from '../../stage/frontier/paths.ts'
import { type Cast, clamp, deg, dice, lerp, TAU, tick, v3 } from './common.ts'
import type { Phases } from './common.ts'
import type { Anchor } from './palm.ts'
import { type Emitter, emitters, type MapInfo, materials, type Paint } from './presets.ts'
import { info, Quads, tint } from './quads.ts'
import { stardust } from './stardust.ts'

type Maps = Map<string, T.Texture>
const color = (v: number[]) => vec3(v[0], v[1], v[2])
// All active branches of FX_Universal for the authored particle materials.
function universal(cast: Cast, images: Maps, key: string, paint: Paint) {
  const { maps, high, low, warp, power, boost, ramp, intensity, dissolve, width, soft } = paint
  const coord = (m: MapInfo) =>
    uv().mul(vec2(m.scale[0], m.scale[1])).add(vec2(m.scroll[0], m.scroll[1]).mul(cast.host.state.time))
  const fetch = (m: MapInfo, q: T.Node<'vec2'>) => texture(images.get(m.name)!, q).r
  let bend: T.Node<'vec2'> = vec2(0)
  if (maps.Distort) {
    const q = coord(maps.Distort)
    bend = vec2(fetch(maps.Distort, q), fetch(maps.Distort, q.yx.add(0.37)))
      .sub(0.5)
      .mul(warp)
  }
  const v = fetch(maps.Main, coord(maps.Main).add(bend)).max(0).pow(power)
  let rgb = mix(color(low), color(high), smoothstep(ramp[0], ramp[1], v))
    .mul(intensity)
    .mul(tint.rgb)
  let a = v
    .mul(boost)
    .saturate()
    .mul(paint.alpha * high[3])
  if (maps.Mask) a = a.mul(fetch(maps.Mask, coord(maps.Mask).add(bend.mul(0.5))))
  if (maps.Dissolve) {
    const amount = info.x.add(paint.fade).add(tint.w.oneMinus().mul(dissolve)).saturate()
    const d = fetch(maps.Dissolve, coord(maps.Dissolve).add(bend))
    const lo = amount.mul(1 + 2 * width).sub(2 * width),
      hi = lo.add(2 * width)
    const keep = smoothstep(lo, hi, d)
    const band = keep.mul(smoothstep(hi, hi.add(0.08), d).oneMinus()).mul(amount.step(0.002))
    rgb = rgb.add(color(paint.edge).mul(intensity).mul(band))
    a = a.mul(keep).mul(mix(tint.w, 1, dissolve))
  } else a = a.mul(tint.w)
  if (key === 'BH_Shell' || key === 'BH_AimRim' || key === 'BH_AimBody') {
    const dot = normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs().saturate()
    if (key === 'BH_AimBody') a = a.mul(dot.sqrt().mul(0.6).add(0.4))
    else {
      const shell = key === 'BH_Shell'
      const facing = dot.oneMinus().pow(shell ? 3.2 : 3.5)
      a = a.mul(facing)
      rgb = rgb.add((shell ? vec3(0.3, 0.168, 0.6) : vec3(0.24, 0.135, 1.17)).mul(facing))
    }
  }
  if (soft) a = a.mul(cast.eye.add(positionView.z).div(soft).saturate())
  // Only a fraction of the additive sparks and arcs returns from the wet floor.
  if (key === 'BH_Swoosh' || key.startsWith('World_') || key === 'BH_Rays' || key === 'BH_Shell')
    rgb = rgb.mul(mix(0.19, 1, smoothstep(-0.1, 0.02, cameraPosition.y)))
  const mat = cast.material(
    'SC | ' + key,
    vec4(rgb.mul(a.saturate()), a.saturate()),
    paint.blend === 1 ? 'add' : 'over',
  )
  if (['BH_Rays', 'BH_SoftWhite', 'World_KillCross', 'World_KillStar'].includes(key)) mat.depthTest = false
  if (key === 'BH_Shell') mat.side = T.FrontSide
  return mat
}

type Group = {
  e: Emitter
  origin: T.Vector3
  scale: number
  frame: T.Quaternion
  begin: number
  end: number
  kill: number
  gain: number
}
const z = v3(0, 0, 1)
function source(
  e: Emitter,
  origin: T.Vector3,
  rot: T.Quaternion,
  scale: number,
  begin: number,
  end: number,
  kill: number,
  gain: number,
): Group {
  const [x, y, z, w] = e.quat
  const frame = rot
    .clone()
    .multiply(new T.Quaternion(-x, -y, z, w))
    .normalize()
  return { e, origin, scale, frame, begin: begin + e.delay, end, kill, gain }
}
interface Particle {
  group: Group
  start: number
  life: number
  size: number
  angle: number
  spin: number
  a: number
  h: number
  rad: number
  speed: number
  id: number
}
// Diameter, lifetime, azimuth, angular velocity and relative light output.
// Each sweep stays in its original local emission plane at every camera angle.
const orbitArcs: Record<string, number[][]> = {
  Arc_0: [[17.1, 0.702, 1.55, -7.35, 0.44]],
  Arc_1: [
    [17.36, 0.666, 2.263, -8.31, 0.35],
    [19.6, 0.687, 2.38, -7.41, 0.624],
  ],
  Arc_2: [
    [20.75, 0.719, 0.643, -7.59, 0.586],
    [19.62, 0.633, 2.4, -7.23, 0.49],
  ],
  Arc_3: [
    [22.14, 0.716, 2.472, -8.45, 1.16],
    [24.75, 0.793, 1.746, -8.88, 0.957],
  ],
}
const ringBurn = [
  [0, 0, 0.25, 0.25],
  [0.4, 0.1, 0.833333, 0.833333],
  [1, 0.95, 1.416667, 1.416667],
]
function schedule(groups: Group[]) {
  const particles: Particle[] = []
  const rng = dice(92133)
  const range = (a: number[]) => rng(a[0], a[1])
  for (const group of groups) {
    const { e, begin, end } = group
    const n = e.burst + Math.max(0, Math.floor((end - begin) * e.rate + 1e-6))
    for (let i = 0; i < n; i++) {
      const start = begin + (i < e.burst ? 0 : (i - e.burst + 1) / e.rate)
      const a = rng(0, TAU)
      const h =
        e.shape === 4 ? Math.cos((e.prefab === 'Muzzle' ? 28 : 42) * deg * Math.sqrt(rng())) : rng(-1, 1)
      const r = e.radius * (1 - e.thickness + e.thickness * rng()) ** (e.shape === 0 ? 1 / 3 : 0.5)
      const p = {
        group,
        start,
        life: range(e.life),
        size: range(e.size),
        angle: range(e.angle),
        spin: range(e.spin),
        a,
        h,
        rad: r,
        speed: range(e.speed),
        id: i,
      }
      if (e.label === 'Rays') p.size = e.delay === 0 ? 45.6 : 49.2
      if (e.label === 'RingIn') p.size *= 0.975
      const arc = orbitArcs[e.label]?.[i]
      if (arc) {
        p.size = arc[0]
        p.life = arc[1]
        p.angle = arc[2]
        p.spin = arc[3]
      }
      particles.push(p)
    }
  }
  return particles
}
const curve = (keys: number[][], u: number) => {
  if (!keys.length) return 1
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1],
      b = keys[i]
    if (u <= b[0]) {
      const dt = Math.max(1e-6, b[0] - a[0]),
        t = (u - a[0]) / dt
      if (a.length === 2) return lerp(a[1], b[1], t)
      return lerp(a[1], b[1], t * t * (3 - 2 * t)) + dt * t * (1 - t) * ((1 - t) * a[3] - t * b[2])
    }
  }
  return keys[keys.length - 1][1]
}

function pieces(
  cast: Cast,
  key: string,
  n: number,
  geo: T.BufferGeometry,
  mat: T.MeshBasicNodeMaterial,
  order: number,
) {
  const state = new T.InstancedBufferAttribute(new Float32Array(n * 4), 4)
  const tone = new T.InstancedBufferAttribute(new Float32Array(n * 4), 4)
  if (key !== 'BH_Rock') {
    geo.setAttribute('particleState', state)
    geo.setAttribute('particleLight', tone)
  }
  const mesh = cast.hold(new T.InstancedMesh(cast.hold(geo), mat, n))
  mesh.name = 'SC | ' + key
  mesh.renderOrder = order
  mesh.frustumCulled = false
  cast.root.add(mesh)
  const o = new T.Object3D(),
    q = new T.Quaternion()
  let i = 0
  return {
    put(
      pos: T.Vector3,
      axis: T.Vector3,
      group: Group,
      size: number,
      angle: number,
      alpha: number,
      boost: number,
    ) {
      o.position.copy(pos)
      if (key === 'BH_Rock') o.quaternion.setFromAxisAngle(axis, angle)
      else o.quaternion.copy(group.frame).multiply(q.setFromAxisAngle(z, angle))
      if (key === 'World_Plate') o.scale.set(size, size * 0.24, size * 0.7)
      else o.scale.setScalar(size)
      o.updateMatrix()
      mesh.setMatrixAt(i, o.matrix)
      const g = group.gain * boost
      tone.setXYZW(i, g, g, g, alpha)
      i++
    },
    flush() {
      mesh.visible = i > 0
      mesh.count = i
      if (i) {
        mesh.instanceMatrix.needsUpdate = true
        tone.needsUpdate = true
      }
      i = 0
    },
  }
}

async function collect(
  cast: Cast,
  groups: Group[],
  images: Maps,
  path?: Path,
  ph?: Phases,
  stones: T.BufferGeometry[] = [],
  aim?: Anchor,
) {
  const items = schedule(groups)
  const keys = [...new Set(items.map(p => p.group.e.mat))]
  const files = new Set(keys.flatMap(k => Object.values(materials[k]?.maps ?? {}).map(m => m.name)))
  await Promise.all(
    [...files].map(async name => {
      if (!images.has(name)) images.set(name, await cast.texture(name))
    }),
  )
  const batches = new Map<string, Quads>(),
    solid = new Map<string, ReturnType<typeof pieces>>()
  for (const k of keys) {
    const parts = items.filter(p => p.group.e.mat === k)
    const count = parts.length
    if (k === 'BH_Rock') {
      // Violet forward scatter dims as near fragments leave the ash plume.
      const eye = positionWorld.sub(cameraPosition)
      const ray = uniform(path!.goal).sub(cameraPosition).normalize()
      const scatter = ray
        .dot(eye.normalize())
        .saturate()
        .pow(49)
        .mul(smoothstep(0.97, 4.95, eye.length()))
      const base = normalWorld.y
        .add(1)
        .mul(0.0068)
        .mul(vec3(0.73, 0.69, 1))
      const stone = cast.material(
        'BlackHole | expelled basalt',
        base.add(scatter.mul(vec3(0.235, 0.103, 0.54))),
        'solid',
      )
      stones.forEach((geo, i) => solid.set(k + i, pieces(cast, k, count, geo, stone, 0)))
      continue
    }
    if (k === 'World_Plate') {
      const plate = cast.material(
        'Drone | broken armour',
        normalWorld.y
          .mul(0.38)
          .add(0.48)
          .mul(vec3(0.1, 0.11, 0.13)),
        'solid',
      )
      // Armour torn off a swallowed drone cannot occlude the event horizon
      // from inside the accreting sphere.
      const captured = uniform(0),
        captureRadius = 4.73 * (cast.host.params.horizonSize ?? 1)
      if (ph)
        cast.layers.push(({ t }) => {
          const squeeze = clamp((t - ph.collapse) / 0.45)
          captured.value = t < ph.silent ? captureRadius * (1 - squeeze * squeeze) : 0
        })
      plate.maskNode = positionWorld.distance(uniform(path!.goal)).greaterThan(captured)
      solid.set(k, pieces(cast, k, count, new T.BoxGeometry(), plate, 0))
      continue
    }
    const paint = materials[k],
      mat = universal(cast, images, k, paint)
    if (parts[0].group.e.mode === 4) {
      // SM_FX_Sphere has 33×21 vertices and extends from -1 to +1.
      const geo =
        k === 'BH_Shell' || k === 'BH_AimBody' || k === 'BH_AimRim'
          ? new T.SphereGeometry(1, 32, 20)
          : new T.PlaneGeometry()
      solid.set(k, pieces(cast, k, count, geo, mat, paint.order))
    } else batches.set(k, new Quads(cast, count, mat, paint.order))
  }
  const pos = v3(),
    axis = v3(),
    vel = v3(),
    anchor = v3()
  return (t: number) => {
    const shrink = ph ? 1 - 0.7 * clamp((t - ph.collapse) / 0.45) ** 2 : 1
    for (const p of items) {
      const { group: g, life, start } = p
      // Prefabs spawned in Update are advanced before source renders the
      // current tick. Avoid leaking any of that lead into the preceding stage.
      const born = g.begin - g.e.delay
      const immediate =
        g.e.prefab === 'Open' || g.e.prefab === 'Explode' || g.e.prefab === 'Break' || g.e.prefab === 'Muzzle'
      const age = t - start + (immediate ? 1 / 60 : 0)
      if (t < born - 1e-6 || age < 0 || age >= life || t >= g.kill) continue
      const { e, frame, origin, gain } = g,
        u = age / life
      const scale = g.scale * (e.prefab === 'Core' ? shrink : 1)
      const smoke = e.mat === 'BH_Smoke'
      const alpha = curve(e.fades, u) * (smoke ? 0.47 : 1),
        size = p.size * curve(e.sizeKeys, u) * scale * (smoke ? 0.79 : e.label === 'CoreFlash' ? 1.28 : 1)
      if (alpha <= 0.001 || size < 0.00001) continue
      const ang = p.angle + p.spin * age
      const dist = e.drag > 0 ? (1 - Math.exp(-e.drag * age)) / e.drag : age
      const a = p.a + e.orbit * age,
        c = Math.cos(a),
        s = Math.sin(a),
        r = Math.sqrt(1 - p.h * p.h)
      // A detached particle keeps its world-space initial velocity.
      const velocity = e.local && e.mat !== 'BH_Rock' ? p.speed / scale : p.speed
      const speed = velocity * Math.exp(-e.drag * age) + e.radial
      const radial = p.rad + velocity * dist + e.radial * age
      if (e.shape === 10) {
        axis.set(c, s, 0)
        pos.copy(axis).multiplyScalar(radial)
        vel.set(c * speed - s * radial * e.orbit, s * speed + c * radial * e.orbit, 0)
      } else if (e.shape === 4) {
        axis.set(c * r, s * r, -p.h)
        pos.set(c * p.rad, s * p.rad, 0).addScaledVector(axis, velocity * dist)
        vel.copy(axis).multiplyScalar(speed)
      } else {
        axis.set(c * r, p.h, -s * r)
        pos.copy(axis).multiplyScalar(radial)
        vel.copy(axis).multiplyScalar(speed)
      }
      pos.applyQuaternion(frame).multiplyScalar(scale)
      if (e.prefab === 'Seed' && path) {
        if (e.local) pos.add(cast.at(start).marks.center ?? locate(path, start, anchor))
        else pos.add(aim?.seed ?? locate(path, t, anchor))
      } else pos.add(origin)
      vel.applyQuaternion(frame).multiplyScalar(scale)
      pos.y -= e.gravity * 4.905 * age * age
      vel.y -= e.gravity * 9.81 * age
      if (e.mode === 4) {
        const exposure = e.mat === 'BH_Swoosh' ? (orbitArcs[e.label]?.[p.id]?.[4] ?? 1) : 1
        solid
          .get(e.mat === 'BH_Rock' ? e.mat + (p.id % stones.length) : e.mat)!
          .put(pos, axis, g, size, ang, alpha, exposure)
        continue
      }
      const stretch = e.mode === 1
      let length = stretch ? size * e.stretched[0] + vel.length() * e.stretched[1] : size
      if (e.mat === 'BH_StreakH')
        length *=
          e.prefab === 'Open'
            ? 9 / 64
            : e.prefab === 'Collapse'
              ? 3 / 20
              : e.prefab === 'Seed'
                ? 0.5 / 2.2
                : 1.2 / 5
      if (e.mat === 'World_KillCross')
        length = scale * 13 * (u <= 0.25 ? lerp(0.35, 1, u * 4) : 1 + (u - 0.25) * 0.2)
      const dissolve = e.label === 'Veins' ? u : e.mat === 'World_ShockRing' ? curve(ringBurn, u) : 0
      batches
        .get(e.mat)!
        .put(
          pos,
          stretch ? vel : null,
          size * 0.5,
          length * 0.5,
          ang,
          dissolve,
          0,
          0,
          0,
          gain,
          gain,
          gain,
          alpha,
        )
    }
    for (const b of batches.values()) b.flush()
    for (const b of solid.values()) b.flush()
  }
}

export async function holeParticles(
  cast: Cast,
  path: Path,
  ph: Phases,
  rot: T.Quaternion,
  stones: T.BufferGeometry[],
  veins: T.Texture,
  anchor: Anchor,
  capturedScales?: Record<string, number>,
) {
  const gain: Record<string, Record<string, number>> = {
    Aim: { Ring: 0.092, RingB: 0.115, Glow: 0.22, BodyRim: 0.52, Arcs: 0.7 },
    Open: { Nebula: 0.19, Whiteout: 0.34, Veins: 0.55, Flash: 0.89 },
    Collapse: { RingIn: 1.53 },
    Explode: { Whiteout: 0.145, Rays: 0.42, CoreFlash: 1.56, Smoke: 0.33, Haze: 0.53 },
  }
  const begin: Record<string, number> = {
    Muzzle: 0,
    Seed: 0,
    Open: ph.open,
    Core: ph.open,
    Rocks: ph.open,
    Surge: ph.surge,
    Collapse: ph.collapse,
    Explode: ph.blast,
  }
  const groups: Group[] = [],
    identity = new T.Quaternion()
  const yaw = new T.Quaternion().setFromAxisAngle(v3(0, 1, 0), -Math.atan2(-path.axis.x, path.axis.z))
  for (const e of emitters) {
    const k = e.prefab
    if (k === 'Impact' || k === 'Aim' || k === 'Break') continue
    const muzzle = k === 'Muzzle',
      core = k === 'Core' || k === 'Rocks'
    const dir = muzzle || k === 'Seed' ? yaw : core || k === 'Surge' ? rot : identity
    groups.push(
      source(
        e,
        muzzle ? path.from! : path.goal,
        dir,
        muzzle ? 1 : 1.9,
        begin[k],
        k === 'Seed' ? ph.open : k === 'Surge' ? ph.collapse : core ? ph.silent : begin[k],
        core ? ph.silent : k === 'Surge' ? ph.collapse + 0.35 : Infinity,
        gain[k]?.[e.label] ?? 1,
      ),
    )
  }
  const held =
    cast.offset > 0
      ? emitters
          .filter(e => e.prefab === 'Aim')
          .map(e => {
            const g = source(e, anchor.position, identity, 1, -cast.offset, 0, 0.25, gain.Aim[e.label] ?? 1)
            groups.push(g)
            return { g, rotation: g.frame.clone() }
          })
      : []
  const scaleByID: Record<string, number> = capturedScales ?? {
    drone53: 1.266261,
    drone34: 1.376509,
    drone52: 1.283354,
    drone43: 1.292125,
    drone44: 1.280734,
    drone31: 1.433447,
    drone35: 1.267123,
    drone36: 1.42532,
    drone41: 1.267309,
    drone45: 1.465338,
  }
  const kills = emitters.filter(e => e.prefab === 'Break')
  const samples = cast.host.samples
  for (let i = 1; i < samples.length; i++)
    for (const [name, width] of Object.entries(scaleByID)) {
      const at = samples[i],
        p = samples[i - 1].marks[name]
      if (!p || at.marks[name]) continue
      const start = tick(at.t - cast.offset)
      const scale = width * Math.max(1, Math.min(3, p.distanceTo(at.marks.view ?? at.hero) * 0.035))
      const axis = path.goal.clone().sub(p).normalize()
      if (start >= ph.blast) axis.negate()
      const rot = new T.Quaternion().setFromUnitVectors(v3(0, 0, -1), axis)
      for (const e of kills) {
        const glow =
          start < ph.blast && (e.mat === 'World_KillCross' || e.mat === 'World_KillStar') ? 0.61 : 1
        groups.push(source(e, p, rot, scale, start, start, Infinity, glow))
      }
    }
  const maps = new Map([['BHVeins', veins]])
  const draw = await collect(cast, groups, maps, path, ph, stones, anchor)
  stardust(cast, path, ph, rot, maps.get('Glow')!, anchor)
  cast.layers.push(({ t }) => {
    if (t < 0.25) for (const { g, rotation } of held) g.frame.multiplyQuaternions(anchor.rotation, rotation)
    draw(t)
  })
}

export function impacts(cast: Cast, paths: Path[]) {
  const groups: Group[] = [],
    identity = new T.Quaternion()
  for (const path of paths) {
    const { at, point, surface } = path.hit!
    const scale = path.number === 15 ? 1.32 : 0.44 + 0.135 * path.radius
    for (const e of emitters) {
      if (e.prefab !== 'Impact' || (e.label === 'Ring' && surface !== 'ground')) continue
      const gain = e.label === 'Sparks' || e.label === 'Embers' ? 1.24 : 0.37
      groups.push(source(e, point, identity, scale, at, at, Infinity, gain))
    }
  }
  return collect(cast, groups, new Map())
}
