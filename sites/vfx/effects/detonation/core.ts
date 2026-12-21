import * as T from 'three/webgpu'
import { perspectiveDepthToViewZ, cameraNear, cameraFar, viewportDepthTexture } from 'three/tsl'
import type { Host, Frame } from '../../stage/cast.ts'

export const RAD = Math.PI / 180
export const TAU = Math.PI * 2
export const sat = (x: number) => Math.min(1, Math.max(0, x))
export function smooth(a: number, b: number, x: number) {
  const k = sat((x - a) / (b - a))
  return k * k * (3 - 2 * k)
}
export function hermite(a: number, b: number, da: number, db: number, k: number) {
  return a + k * (da + k * (3 * (b - a) - 2 * da - db + k * (2 * (a - b) + da + db)))
}

export function curve(...pairs: number[]) {
  const last = pairs.length - 2
  const slope = (a: number) => (pairs[a + 3] - pairs[a + 1]) / (pairs[a + 2] - pairs[a])
  const tangent = (a: number) =>
    a === 0 ? slope(0) : a === last ? slope(a - 2) : (slope(a - 2) + slope(a)) * 0.5
  const keys: { a: number; b: number; v: number; w: number; m: number; n: number }[] = []
  for (let i = 0; i < last; i += 2) {
    const span = pairs[i + 2] - pairs[i]
    keys.push({
      a: pairs[i],
      v: pairs[i + 1],
      b: pairs[i + 2],
      w: pairs[i + 3],
      m: tangent(i) * span,
      n: tangent(i + 2) * span,
    })
  }
  return (t: number) => {
    for (const { a, b, v, w, m, n } of keys) {
      if (t <= b) return hermite(v, w, m, n, sat((t - a) / (b - a)))
    }
    return pairs[last + 1]
  }
}

export function random(seed: number) {
  const ring = new Int32Array(56),
    max = 2147483647
  let v = 161803398 - Math.abs(seed),
    w = 1
  ring[55] = v
  for (let i = 1; i < 55; i++) {
    const j = (21 * i) % 55
    ring[j] = w
    w = v - w
    if (w < 0) w += max
    v = ring[j]
  }
  for (let pass = 0; pass < 4; pass++)
    for (let i = 1; i < 56; i++) {
      ring[i] -= ring[1 + ((i + 30) % 55)]
      if (ring[i] < 0) ring[i] += max
    }
  let a = 0,
    b = 21
  return () => {
    a = (a % 55) + 1
    b = (b % 55) + 1
    let n = ring[a] - ring[b]
    if (n === max) n--
    if (n < 0) n += max
    ring[a] = n
    return n / max
  }
}

export function surface(fragmentNode: T.Node, side: T.Side = T.DoubleSide) {
  const m = new T.MeshBasicNodeMaterial()
  m.fragmentNode = fragmentNode
  m.side = side
  m.forceSinglePass = true
  m.transparent = true
  m.depthWrite = false
  m.fog = false
  // The fragment programs return pre-multiplied light plus extinction.
  // Leaving premultipliedAlpha off avoids a second multiplication in setupOutput.
  m.blending = T.CustomBlending
  m.blendEquation = T.AddEquation
  m.blendSrc = T.OneFactor
  m.blendDst = T.OneMinusSrcAlphaFactor
  return m
}

export function mesh(
  parent: T.Object3D,
  name: string,
  order: number,
  geo: T.BufferGeometry,
  mat: T.Material,
) {
  const obj = new T.Mesh(geo, mat)
  obj.name = 'Explosion / ' + name
  obj.renderOrder = order
  parent.add(obj)
  return obj
}

const files = [
  'ExplosionRune',
  'ExplosionScar',
  'GroundScar',
  'ExplosionLine',
  'ExplosionBars',
  'Spark',
  'Glow',
  'Smoke',
  'SkyStar',
  'noise0045',
  'noise0086',
  'noise00159',
  'NoiseCloud',
  'NoiseCell',
  'NoiseRidge',
  'GlowSoft',
  'ShockRing',
  'Flare',
] as const
export type Maps = Record<(typeof files)[number], T.Texture> & { pressure: T.Data3DTexture }
export async function loadMaps(): Promise<Maps> {
  const loader = new T.TextureLoader()
  const path = 'fx/blast/tex/'
  const [raw, entries] = await Promise.all([
    fetch(path + 'OrbitPressure.bin').then(r => {
      if (!r.ok) throw new Error('OrbitPressure ' + r.status)
      return r.arrayBuffer()
    }),
    Promise.all(
      files.map(async name => {
        const map = await loader.loadAsync(path + name + '.png')
        const noise = name.startsWith('noise')
        if (name === 'ExplosionBars' || name === 'GroundScar' || noise || name.startsWith('Noise'))
          map.wrapS = map.wrapT = T.RepeatWrapping
        map.name = 'Explosion / ' + name
        map.colorSpace = noise ? T.SRGBColorSpace : T.NoColorSpace
        map.generateMipmaps = !noise
        map.minFilter = noise ? T.LinearFilter : T.LinearMipmapNearestFilter
        if (name === 'ExplosionScar') {
          map.minFilter = T.LinearMipmapLinearFilter
          map.anisotropy = 4
        }
        return [name, map] as const
      }),
    ),
  ])
  if (raw.byteLength !== 96 ** 3) throw new Error('Bad OrbitPressure field')
  const pressure = new T.Data3DTexture(new Uint8Array(raw), 96, 96, 96)
  pressure.name = 'Pyroclast / OrbitPressure'
  pressure.wrapS = pressure.wrapT = pressure.wrapR = T.RepeatWrapping
  pressure.format = T.RedFormat
  pressure.minFilter = pressure.magFilter = T.LinearFilter
  pressure.needsUpdate = true
  return { ...Object.fromEntries(entries), pressure } as Maps
}

export const sceneDepth = perspectiveDepthToViewZ(viewportDepthTexture(), cameraNear, cameraFar).negate()

export function timeline(h: Host) {
  const first = (phase: number, def: number) => h.samples.find(s => s.marks.phase?.x === phase)?.t ?? def
  const confirm = first(2, h.release)
  const guide = first(3, confirm + 1.7)
  const fall = first(4, guide + 0.32)
  const land = first(5, fall + 0.26)
  const blast = first(6, land + 0.22)
  const plume = first(7, blast + 0.95)
  const release = h.at(confirm)
  const target = (h.at(guide).marks.point ?? release.marks.point ?? release.aim).clone()
  const yaw = (name: string, fallback: number) => {
    const v = h.samples.find(s => s.marks[name]?.lengthSq() > 0.9)?.marks[name]
    return v ? -Math.atan2(v.x, -v.z) : fallback
  }
  const rotations = { tower: yaw('tower', 0.721), dome: yaw('dome', 1.035), plume: yaw('plume', -1.462) }
  // The replay clock can differ from the scaled source clock. FxUnit uses the
  // latter, including hit stops. Resolve phase boundaries once, never from
  // interpolated enum values near the boundary.
  const startGame = h.samples[0]?.marks.game?.x ?? 0
  const gameAt = (t: number) => h.at(t).marks.game?.x ?? startGame + t
  const gCast = gameAt(confirm),
    gGuide = gameAt(guide),
    gFall = gameAt(fall)
  const gLand = gameAt(land),
    gPlume = gameAt(plume)
  const view = h.at(land).marks.view
  const strike =
    h.samples.find(
      s =>
        s.marks.phase?.x === 5 &&
        s.t >= land + 0.06 &&
        (view && s.marks.view ? view.distanceToSquared(s.marks.view) > 1e-8 : s.marks.phase.y >= 0.12),
    )?.t ?? land + 0.12
  const warmFlash = h.at(land + ((strike - land) * 0.07) / (0.07 + 0.05)).t
  const kills: { time: number; point: T.Vector3; scale: number }[] = []
  for (let i = 1; i < h.samples.length; i++) {
    const row = h.samples[i],
      prev = h.samples[i - 1]
    if (row.t < land || row.t > plume + 0.12) continue
    for (const key of Object.keys(prev.marks)) {
      if (!key.startsWith('drone') || key in row.marks) continue
      const pos = prev.marks[key]
      if (pos.distanceToSquared(target) > 32 ** 2) continue
      // Drone 39 in the captured take. Divide the recorded mesh scale by
      // BP_Drone's local model scale to recover the actor's real size.
      const body = key === 'drone39' ? 3.464269835 / 2.750041 : 1.35
      const distance = (row.marks.view ?? row.hero).distanceTo(pos)
      kills.push({
        time: row.t,
        point: pos.clone().sub(target),
        scale: body * Math.min(3, Math.max(1, 0.035 * distance)),
      })
    }
  }
  const gStrike = gameAt(strike)
  function clock(f: Frame) {
    const t = f.t
    const mark = f.marks.game
    const row = mark && h.samples[Math.round(mark.z)]
    const offset = row ? (t - row.t) * mark.y : 0
    const game = mark ? mark.x + (Math.abs(offset) > 1e-6 ? offset : 0) : startGame + t
    const age = (start: number, zero: number) => (t + 1e-6 < start ? t - start : Math.max(0, game - zero))
    return {
      t,
      game,
      cast: age(confirm, gCast),
      guide: age(guide, gGuide),
      fall: age(fall, gFall),
      land: t - land,
      fire: age(land, gLand),
      jet: age(plume, gPlume),
      pit: age(strike, gStrike),
    }
  }
  // Per-instance art controls. Keep replay event times and target positions
  // independent of the visual size of the attack.
  const art = {
    sealSpan: h.params.sealSpan ?? 1,
    sealSpin: h.params.sealSpin ?? 1,
    fireball: h.params.fireball ?? 1,
    plumeWidth: h.params.plumeWidth ?? 1,
    debrisSize: h.params.debrisSize ?? 1,
    smokeOpacity: h.params.smokeOpacity ?? 1,
    ventHeight: h.params.ventHeight ?? 1,
  }
  return { confirm, guide, fall, land, blast, plume, strike, warmFlash, target, rotations, kills, clock, art }
}
export type Timeline = ReturnType<typeof timeline>
export type Clock = ReturnType<Timeline['clock']>
export type Draw = (f: Frame, time: Clock) => void
