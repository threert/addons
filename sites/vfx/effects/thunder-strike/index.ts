import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Skill } from '../../stage/cast.ts'
import { fetchFile, gunzip } from '../../stage/track.ts'
import type { Span, GeometryData, Take } from '../../stage/arena/format.ts'
import { excavated } from '../../stage/arena/ground.ts'
import { lightning } from './lightning.ts'

export const parameters = [
  {
    id: 'indicatorRadius',
    label: 'Target ring radius',
    min: 2,
    max: 7,
    step: 0.1,
    value: 4.5,
    unit: 'm',
    previewAt: 0.63,
  },
  {
    id: 'boltWidth',
    label: 'Bolt width',
    min: 0.4,
    max: 2.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2,
  },
  {
    id: 'branchIntensity',
    label: 'Branch brightness',
    min: 0,
    max: 2.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2,
  },
  {
    id: 'coronaIntensity',
    label: 'Blue corona',
    min: 0,
    max: 2.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2,
  },
  {
    id: 'sparkIntensity',
    label: 'Spark brightness',
    min: 0,
    max: 3,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 2.21,
  },
  {
    id: 'dustDensity',
    label: 'Dust density',
    min: 0,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.5,
  },
  {
    id: 'scarLife',
    label: 'Crater cooling time',
    min: 1,
    max: 10,
    step: 0.1,
    value: 5.6,
    unit: 's',
    previewAt: 4,
  },
  ...castControls,
]

// The strip data are pairs of world-space vertices and the bolt
// coordinates used for the pulse along each connected discharge.
// The ground pattern, ribbons, particle atlas and emission remain 3D draws.
export async function create(h: Host): Promise<Skill> {
  const [take, data, particles] = await Promise.all([
    fetchFile('fx/thunder/storm.json').then(r => r.json() as Promise<Take>),
    gunzip('fx/thunder/storm.pack'),
    new T.TextureLoader().loadAsync('fx/thunder/particles.png'),
  ])
  particles.wrapS = particles.wrapT = T.RepeatWrapping
  const floats = ([o, n]: Span) => new Float32Array(data, o, n)
  const decals = new Set<T.BufferGeometry>()
  function geometry(g: GeometryData) {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.BufferAttribute(floats(g.position), 3))
    if (g.uv) geo.setAttribute('uv', new T.BufferAttribute(floats(g.uv), 2))
    if (g.uv1) geo.setAttribute('scarData', new T.BufferAttribute(floats(g.uv1), 2))
    geo.setIndex(new T.BufferAttribute(new Uint32Array(data, ...g.index), 1))
    decals.add(geo)
    return geo
  }
  const { state } = h
  const previous = {
    lamps: state.lamps.value.clone(),
    colors: state.colors.value.clone(),
    target: state.target.value.clone(),
    charge: state.charge.value,
    black: h.root.userData.black,
  }
  // The take has two black frames. Do not leak their bloom setting into
  // the rest of playback, particularly when the viewer seeks backwards.
  let flashing = false,
    priorBloom: number | undefined
  function endFlash() {
    if (flashing && h.root.userData.bloom === 0.028) {
      if (priorBloom === undefined) delete h.root.userData.bloom
      else h.root.userData.bloom = priorBloom
    }
    flashing = false
  }
  const fx = lightning({ take, data, floats, geometry, maps: { particles } }, state, h.params)
  h.root.add(fx.group)
  fx.group.traverse(g => g.layers.enable(6))
  const ordered = take.frames.map(f => f.lights.toSorted((a, b) => b.intensity - a.intensity).slice(0, 4))
  const frames = take.frames
  const ground = h.scene.children.find(o => o instanceof T.Mesh && o.material.name === 'ArenaFloor') as
    | T.Mesh
    | undefined
  const flat = ground?.geometry
  const final = frames.findLast(r => r.scar >= 0)!
  const hollow = flat && excavated(flat, geometry(take.decals[final.scar]), final.point)
  return {
    draw({ t }) {
      let a = 0,
        b = frames.length - 1
      while (b - a > 1) {
        const m = (a + b) >>> 1
        if (frames[m].time <= t) a = m
        else b = m
      }
      const i = Math.abs(t - frames[a].time) <= Math.abs(t - frames[b].time) ? a : b
      const fr = frames[i]
      state.lamps.value.elements.fill(0)
      state.colors.value.elements.fill(0)
      for (const [j, l] of ordered[i].entries()) {
        for (let k = 0; k < 3; k++) {
          state.lamps.value.elements[4 * j + k] = l.pos[k]
          state.colors.value.elements[4 * j + k] = l.intensity * l.color[k]
        }
        state.lamps.value.elements[4 * j + 3] = 1 / (l.range * l.range)
      }
      state.target.value.fromArray(fr.point)
      state.charge.value = fr.bolt ? fr.glow : 0
      h.root.userData.black = fr.black
      if (fr.black) {
        if (!flashing) priorBloom = h.root.userData.bloom
        h.root.userData.bloom = 0.028
        flashing = true
      } else endFlash()
      if (ground && flat && hollow) ground.geometry = fr.scar >= 0 ? hollow : flat
      fx.update(fr, i)
    },
    dispose() {
      for (const g of decals) g.dispose()
      fx.dispose()
      particles.dispose()
      if (ground && flat && ground.geometry === hollow) ground.geometry = flat
      hollow?.dispose()
      state.lamps.value.copy(previous.lamps)
      state.colors.value.copy(previous.colors)
      state.target.value.copy(previous.target)
      state.charge.value = previous.charge
      endFlash()
      if (previous.black === undefined) delete h.root.userData.black
      else h.root.userData.black = previous.black
    },
  }
}
