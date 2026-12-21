import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Frame, Skill } from '../../stage/cast.ts'
import { loadArt, hit, eruption, bowWaves, foldedSail, fissure, cards, trenchMesh } from './geometry.ts'
import { stage, basis, up } from './sheets.ts'
import { castBasis, grip, swordBasis, shot, swing, bell, clamp, lerp, smooth, shifted } from './cast.ts'
import { accents, sparks } from './accents.ts'
import { cutFloor } from './floor.ts'
import { cleave } from './cleave.ts'
import { drift } from './sparks.ts'
import { illuminate } from './lighting.ts'
import { talus } from './talus.ts'

export const parameters = [
  {
    id: 'bladeScale',
    label: 'Sword size',
    min: 0.7,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 0.75,
  },
  {
    id: 'sailSpan',
    label: 'Flame fan width',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'pillarHeight',
    label: 'Charge pillar height',
    min: 0.45,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.15,
  },
  {
    id: 'wakeSpan',
    label: 'Shockwave width',
    min: 0.45,
    max: 1.7,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.95,
  },
  {
    id: 'riftWidth',
    label: 'Ground fissure width',
    min: 0.55,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 7.5,
  },
  {
    id: 'eruptionHeight',
    label: 'Eruption height',
    min: 0.4,
    max: 1.7,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 7.05,
  },
  {
    id: 'inkFlash',
    label: 'Ink flashes',
    min: 0,
    max: 1,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 6.55,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const bladeScale = h.params.bladeScale ?? 1
  const sailSpan = h.params.sailSpan ?? 1
  const pillarHeight = h.params.pillarHeight ?? 1
  const wakeSpan = h.params.wakeSpan ?? 1
  const riftWidth = h.params.riftWidth ?? 1
  const eruptionHeight = h.params.eruptionHeight ?? 1
  const inkFlash = h.params.inkFlash ?? 1
  const art = await loadArt(h.scene)
  const cast = castBasis(h)
  const { front, side, base, start, B, frame, length } = cast
  const flat = basis(up, front)
  const sheets = stage(h.root, art.atlas, h.renderer.samples <= 1)
  const add = sheets.add
  const quad = new T.PlaneGeometry(1, 1)
  const sail = foldedSail(),
    shards = cards('debris')
  const ash = add('Rolling ash', cards('ash'), 14, 'ash', 'ash')
  const incision = add('Incandescent cut', fissure(), 19, 'fissure')
  const plow = add('Travelling spall', shards, 25, 'debris', 'plow')
  const forge = add('Molten flakes', shards, 22, 'forge', 'forge')
  const infall = add('Returning sparks', shards, 21, 'forge', 'forge')
  const recall = add('Recapture', quad, 16, 'recall')
  const strike = add('Ground strike', shards, 26, 'debris', 'debris')
  const recoil = add('Rift recoil', shards, 27, 'debris', 'debris')
  const wake = add('Flanking shock', bowWaves(), 13, 'wake')
  const shroud = add('Rose eclipse', quad, 2, 'shroud')
  const tower = add('Compressed pillar', quad, 8, 'pillar')
  const chips = add('Spall', cards('shale'), 14, 'shale', 'shale')
  const surge = add('Shock mantle', quad, 12, 'score')
  const sword = add('Manifest', art.mesh, 17, 'sword')
  const ground = add('Pool', quad, 3, 'pool')
  const undertow = add('Indigo undertow', sail, 6, 'fan')
  const banks = add('Carmine sails', sail, 7, 'fan')
  const diffuse = add('Caustic', quad, 11, 'gather')
  const tip = add('Rising light', quad, 15, 'flare')
  const flare = add('Spine', quad, 16, 'flare')
  const edge = add('Forward edge', quad, 15, 'front')
  const keel = add('Travelling filament', quad, 3020, 'meridian')
  const breach = add('Pressure wake', quad, 8, 'front')
  const cut = add('Strike axis', quad, 9, 'score')
  const detonation = add('Afterburn', quad, 12, 'eruption')
  const drawing = add('Impact drawing', quad, 3010, 'ink')
  const print = add('Lens and ink', quad, 3030, 'cameraPass')
  const points = sparks.map((_, i) => add('Breaklight ' + i, quad, 18, 'cross'))
  const trench = add('Trench', trenchMesh(length), 1, 'trench', 'trench')
  const restoreLight = illuminate(h)
  const floor = cutFloor(h, cast)
  const stones = cleave(h, art.atlas, art.animation)
  const particles = drift(h.root, cast, art.atlas)
  const quarry = talus(h.root, cast, art.atlas, sheets.depth)
  const colors = h.state.colors.value.elements,
    lamps = h.state.lamps.value.elements
  const originalColors = colors.slice(),
    originalLamps = lamps.slice()
  function lamp(i: number, p: T.Vector3, r: number, power: number, g: number, b: number) {
    p.toArray(lamps, 4 * i)
    lamps[4 * i + 3] = 1 / (r * r)
    colors[4 * i] = power
    colors[4 * i + 1] = power * g
    colors[4 * i + 2] = power * b
    colors[4 * i + 3] = 0
  }

  function draw(f: Frame) {
    sheets.hide()
    const t = cast.clock(f)
    const s = (a: number, b: number) => smooth(a, b, t)
    const pulse = (c: number, w: number) => bell(t, c, w)
    const g = grip(f)
    const { pos: cam, view, face, size, fov } = shot(t, f, cast)
    const blade = swordBasis(t, cast),
      dir = blade[1]
    const chest = f.marks.chest ?? f.bones.Hips ?? f.hero
    const age = t - hit,
      ae = t - eruption
    const advance = clamp(age / 0.684, 0, 1),
      sweep = s(swing - 0.026, hit)
    const z = 6 * sweep + advance * (49 + advance * 97)
    const y =
      (1 - sweep) * Math.max(0, g.y - base.y) + Math.max(0, g.y - base.y - 5) * (1 - smooth(0, 0.56, age))
    const shear = smooth(0.29, 0.77, age)
    const attack = s(swing + 0.067, hit - 0.012) * (1 - s(5.3, 5.565))
    const fall = collectedLength(f, t)
    const open = clamp(
      f.marks.cut?.x ?? (ae < 0.419 ? -110 * Math.log(1 - Math.max(0, ae) / 0.42) : 1e5),
      1,
      390,
    )
    const rupture = smooth(-0.04, 0.18, ae)
    // The opening in ArenaFloor and both trench walls share the same width.
    const spread = lerp(0.285 + 0.024 * advance, 1, rupture) * riftWidth

    accents(t, f, cast, face, cam, fov, drawing, points, print, inkFlash)
    const reveal = 1.5 * 1.12 * s(0.14, 0.79) * (1 - s(8.23, 8.94))
    const grow = s(1.68, 1.856),
      gather = 1 - s(3.52, 3.745)
    const lift = grow * gather,
      swell = pulse(1.89, 0.22) + pulse(2.88, 0.18)
    const collect = s(3.38, 3.64) * (1 - s(3.87, 4.065))
    const ignite = pulse(3.868, 0.095) + pulse(4.105, 0.083)
    const pressure = s(3.93, 4.09) * (1 - s(4.49, 4.68))
    const charge = s(0.14, 0.85) * (1 - s(hit, hit + 0.27))
    const hot = 0.24 * s(0.45, 1.13) + 0.74 * s(1.1, 1.5) * (1 - s(hit, hit + 1.1))
    sword.set(g, blade, 1.36 * bladeScale, bladeScale, bladeScale, 0, t, reveal, hot)
    sword.localEye.value.copy(f.camera.position).applyMatrix4(sword.mesh.matrix.clone().invert())
    lamp(
      0,
      shifted(g, dir, 0.47 * bladeScale).addScaledVector(front, 0.23),
      14,
      charge * (1.29 + lift * 24 + 19 * pulse(hit, 0.14) + 24 * collect + 39 * ignite + 27 * pressure),
      0.085,
      0.23,
    )
    lamp(
      1,
      shifted(chest, cam.clone().sub(chest).normalize(), 1.37).addScaledVector(up, 0.37),
      6,
      2.2 * charge + lift * 3.8 + 3.1 * collect + 6.7 * pressure,
      0.32,
      0.55,
    )
    lamp(
      2,
      B(0, 3.6, z),
      Math.min(52, 22 + z * 0.22),
      attack * (1 - shear) * Math.min(313, 97 + z * 2.15),
      0.112,
      0.164,
    )
    lamp(
      3,
      B(0, 1.62, 6 + 8 * advance),
      12,
      smooth(-0.06, 0.1, age) *
        (1 - smooth(0.72, 1.64, ae)) *
        (9 + 17 * bell(age, 0.19, 0.16) + 21 * bell(ae, 0.12, 0.2)),
      0.074,
      0.15,
    )

    const width = (0.73 + 0.27 * grow) * (0.24 + 0.76 * gather) * sailSpan
    undertow.set(
      shifted(g, view, 0.26),
      face,
      size * width * 1.08,
      size * 0.77,
      size,
      0,
      t,
      lift,
      0.8 + swell,
    )
    banks.set(g, face, size * width, size, size * 0.82, 1, t, lift, 1 + swell)
    const wind = s(3.892, 4.035) * (1 - s(swing, hit - 0.023))
    const lance = s(0.99, 1.13) * (1 - grow) + wind + 0.84 * lift
    const bladeH = size * 1.47 * pillarHeight
    const normal = g.clone().sub(cam).projectOnPlane(dir)
    if (normal.lengthSq() < 0.0001) normal.crossVectors(dir, side)
    const rake = basis(normal, dir)
    forge.set(g, rake, bladeScale, bladeScale, bladeScale, 14, t, s(0.13, 0.18) * (1 - s(0.99, 1.38)))
    infall.set(g, face, size, size, size, 15, t, s(3.37, 3.47) * (1 - s(3.95, 4.16)))
    recall.set(
      shifted(g, dir, 0.69 * bladeScale).addScaledVector(view, -0.08),
      face,
      size * 1.34,
      size * 1.34,
      size * 1.34,
      16,
      t,
      collect,
    )
    tower.set(
      shifted(g, dir, 0.5 * bladeH),
      rake,
      size * (0.54 + 0.53 * wind + 0.68 * lift + 0.17 * ignite),
      bladeH,
      1,
      7,
      t,
      lance,
    )
    const chipClock = Math.max(0, (t - 1.5) * 0.33) + 0.17 * s(2.73, 3.2) + 0.56 * s(3.37, 4.19)
    chips.set(g, face, size, size, size, 8, t, s(1.81, 2.24) * (1 - s(3.97, 4.31)), chipClock)
    const flash =
      pulse(0.789, 0.054) +
      pulse(1.11, 0.07) +
      pulse(1.647, 0.059) +
      pulse(1.79, 0.083) +
      pulse(2.76, 0.087) +
      pulse(hit, 0.05) +
      pulse(eruption, 0.073)
    const pre = s(0.027, 0.21) * (1 - s(1.42, 1.76))
    shroud.set(
      shifted(g, view, 0.6),
      face,
      3.2 * size,
      2.62 * size,
      1,
      6,
      t,
      Math.max(0.97 * pre, charge * (0.74 + 0.26 * lift)),
      flash,
    )
    const pool = 10 + lift * 24
    ground.set(
      shifted(base, up, 0.22),
      flat,
      pool,
      pool,
      pool,
      4,
      t,
      0.56 * charge + lift * 0.52,
      0.14 + 0.6 * swell,
    )
    const air =
      charge * (0.64 + 0.09 * lift + 0.81 * flash + 0.43 * collect + 0.27 * wind) * (1 - 0.9 * s(4.54, 4.69))
    const intake = 0.92 * s(0, 0.085) * (1 - s(0.75, 0.91))
    diffuse.set(
      shifted(g, view, -0.064),
      face,
      1.46 * size,
      1.11 * size,
      size,
      5,
      t,
      Math.max(air, intake),
      0.46 + flash,
    )
    const tipFlash = s(0.23, 0.51) * (1 - s(0.9, 1.22))
    tip.set(
      shifted(g, dir, Math.min(1.5, reveal) * bladeScale).addScaledVector(view, -0.045),
      face,
      0.67 + 3.8 * collect,
      0.42 + 2.9 * collect,
      1,
      0,
      t,
      tipFlash * 0.6 + 0.23 * collect + 0.36 * ignite,
    )
    flare.set(
      shifted(g, view, -0.082),
      face,
      0.77 + lift * 15 + size * (0.66 * collect + 0.54 * pressure),
      0.5 + lift * 3 + size * 0.17 * (pressure + collect),
      1,
      0,
      t,
      charge * (0.08 + 0.11 * lift) + 0.31 * ignite + 0.12 * pressure + (0.65 - 0.54 * s(4.55, 4.69)) * flash,
    )

    // The travelling edge advances along a shallow score before the full fracture opens.
    if (t >= swing + 0.054 && t < 10.01) {
      const localAge = Math.max(0, Math.min(age, 9.36 - hit))
      const mark = Math.min(length, z + Math.max(0, localAge - 0.684) * 93)
      const rush = s(eruption - 0.045, eruption + 0.86)
      const reach = lerp(mark, length, rush)
      const distance = Math.min(length, age >= 0 ? Math.min(reach, Math.max(z, fall)) : reach)
      const foot = B(0, y - 0.08, distance)
      const depth = Math.max(12, foot.clone().sub(cam).dot(front))
      const hold = 1 - s(7.2, 9.32)
      const slender = 0.016 + 0.65 * Math.exp(-2.31 * localAge) + 0.334 * Math.exp(-0.65 * localAge)
      const height = Math.max(19, depth * (0.51 + 0.27 * hold + 0.54 * slender), cast.height * 1.27 * rush)
      keel.set(
        shifted(foot, up, height * 0.5),
        frame,
        depth * 0.365,
        height,
        1,
        0,
        t,
        s(swing + 0.054, hit - 0.018),
        t < 9.36 ? slender : 0.031,
      )
    }
    strike.set(
      B(0, 0, 3.1),
      frame,
      1,
      1,
      1,
      13,
      age,
      smooth(-0.027, 0.022, age) * (1 - smooth(0.98, 1.31, age)),
      0,
    )
    recoil.set(
      B(0, 0, 4.8),
      frame,
      1.36,
      1.36,
      1.36,
      13,
      ae,
      smooth(-0.016, 0.03, ae) * (1 - smooth(1.14, 1.48, ae)),
      1,
    )
    ash.set(base, frame, 1, 1, 1, 19, t, smooth(0, 0.06, ae) * (1 - s(8.76, 9.24)))
    if (ash.mesh.visible) {
      const cameraAxis = new T.Vector3()
      cameraAxis.setFromMatrixColumn(f.camera.matrixWorld, 0)
      ash.right.value.set(cameraAxis.dot(side), cameraAxis.y, cameraAxis.dot(front))
      cameraAxis.setFromMatrixColumn(f.camera.matrixWorld, 1)
      ash.up.value.set(cameraAxis.dot(side), cameraAxis.y, cameraAxis.dot(front))
    }
    const height = (9 + 14 * sweep + 68 * advance) * (1 + 0.18 * bell(ae, 0.11, 0.083))
    edge.set(
      B(0, y + 0.423 * height, z),
      frame,
      height * 1.94,
      height,
      1,
      2,
      t,
      attack,
      0.22 + 0.71 * bell(age, 0.07, 0.14),
    )
    const swellWake = 1 + bell(age, 0.116, 0.13) * 0.36
    wake.set(
      B(0, 0, 1.15),
      frame,
      (8 + advance * 19) * swellWake * wakeSpan,
      (9 + advance * 17) * swellWake * (1 - 0.87 * shear),
      Math.max(1, z + 8),
      9,
      t,
      t < 5.47 ? 0.68 * smooth(-0.047, 0.034, age) : 0,
    )
    const quiet = smooth(0.31, 0.77, age)
    const linePower = 0.83 - 0.42 * quiet + 0.38 * s(5.6, 5.66) + 0.25 * s(6.28, 6.64)
    const len = age < 0 ? Math.max(1, z + 8) : Math.max(1, fall)
    incision.set(
      start,
      frame,
      riftWidth,
      1,
      1,
      17,
      t,
      smooth(-0.022, 0.045, age) * (1 - smooth(0.22, 1.48, ae)),
      len,
    )
    plow.set(start, frame, 1, 1, 1, 18, age, smooth(-0.021, 0.019, age) * (1 - smooth(1.25, 1.81, age)), len)
    cut.set(
      B(0, 0.062, 0.5 * len + 1.2),
      flat,
      (5.95 + advance * 2.67) * riftWidth,
      len,
      1,
      3,
      t,
      t < 7.99 ? smooth(-0.046, 0.076, age) * linePower : 0,
    )
    const crest = 21 + open * 0.51
    breach.set(
      B(0, 0.423 * crest * eruptionHeight, open),
      frame,
      2.43 * crest,
      crest * eruptionHeight,
      1,
      2,
      t,
      smooth(0, 0.055, ae) * (1 - smooth(0.27, 0.69, ae)) * 0.78,
      1.41,
    )
    surge.set(
      B(0, 0.46, open * 0.5 + 1),
      flat,
      22 + open * 0.039,
      open,
      1,
      3,
      t,
      smooth(0, 0.12, ae) * (1 - smooth(0.18, 1.29, ae)) * 0.67,
      1,
    )
    const travel = 32 + 62 * smooth(0, 0.66, ae),
      rise = (28 + 43 * smooth(0, 0.43, ae)) * eruptionHeight
    detonation.set(
      B(0, 0.4 * rise, travel),
      frame,
      travel * 3.63,
      rise,
      1,
      11,
      ae,
      smooth(-0.025, 0.05, ae) * (1 - smooth(0.69, 1.44, ae)),
    )
    quarry.update(f.t)
    particles.update(t)
    stones.update(f.t)
    floor.update(spread, age >= 0 ? fall : 0)
    trench.set(
      start,
      frame,
      spread,
      lerp(0.112, 1, rupture),
      fall / length,
      base.y,
      age,
      age >= 0 ? fall / length : 0,
      eruption - hit,
    )
  }
  function collectedLength(f: Frame, t: number) {
    if (f.marks.extent?.z > 0) return f.marks.extent.z
    const age = Math.max(0, t - hit),
      p = clamp(age / 0.684, 0, 1)
    return lerp(
      Math.min(length, 5 + p * (49 + p * 97) + Math.max(0, age - 0.684) * 93),
      length,
      smooth(-0.04, 0.18, t - eruption),
    )
  }

  // Studio can suppress an effect for a reference frame without advancing its clock.
  // The touched geometry lives in the parent scene, outside the hidden skill group.
  // Restore the original geometry before the sunlight pass collects its casters.
  const off = () => {
    floor.update(0, 0)
    stones.update(0)
  }
  h.root.userData.off = off
  const previous = h.scene.onBeforeRender
  const before: typeof previous = function (this: T.Scene, ...args) {
    if (!h.root.visible) off()
    previous.apply(this, args)
  }
  h.scene.onBeforeRender = before

  function dispose() {
    if (h.root.userData.off === off) delete h.root.userData.off
    if (h.scene.onBeforeRender === before) h.scene.onBeforeRender = previous
    restoreLight()
    quarry.dispose()
    particles.dispose()
    stones.dispose()
    floor.dispose()
    sheets.dispose()
    art.dispose()
    for (let i = 0; i < 16; i++) {
      colors[i] = originalColors[i]
      lamps[i] = originalLamps[i]
    }
  }
  return { draw, dispose }
}
