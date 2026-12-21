import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Skill } from '../../stage/cast.ts'
import { scanFilter } from './filter.ts'
import { collect } from './motion.ts'
import { buildWake } from './wake.ts'
import { Layers } from './layers.ts'
import { refraction } from './refraction.ts'
import { cast } from './cast.ts'

export const parameters = [
  {
    id: 'scanStrength',
    label: 'Scan overlay',
    min: 0,
    max: 1,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1,
  },
  {
    id: 'glitchAmount',
    label: 'Glitch strength',
    min: 0,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 0.18,
  },
  {
    id: 'gridIntensity',
    label: 'Grid brightness',
    min: 0,
    max: 3,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 1,
  },
  {
    id: 'sweepRate',
    label: 'Sweep speed',
    min: 0.65,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1,
  },
  {
    id: 'reticleSize',
    label: 'Lock ring size',
    min: 0.55,
    max: 1.45,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.3,
  },
  {
    id: 'trailLength',
    label: 'Projectile trail length',
    min: 0.4,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.4,
  },
  {
    id: 'burstScale',
    label: 'Impact size',
    min: 0.5,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.88,
  },
  ...castControls,
]

const names = [
  'ScanRing',
  'ScanBox',
  'Glow',
  'GlowSoft',
  'Ring',
  'Square',
  'SquareSolid',
  'InfoFace',
  'InfoEdge',
  'InfoStar',
  'Smoke',
  'NoiseCloud',
  'Digital',
  'Spark',
  'Flare',
  'NoiseCell',
  'NoiseRidge',
  'ShockRing',
  'GroundScar',
] as const
export type ScanMasks = Record<(typeof names)[number], T.Texture>

export async function create(h: Host): Promise<Skill> {
  const loader = new T.TextureLoader()
  const masks = {} as ScanMasks
  await Promise.all(
    names.map(async name => {
      const map = await loader.loadAsync('fx/scan/T_FX_' + name + '.png')
      map.name = 'Scan | ' + name
      map.colorSpace = T.NoColorSpace
      map.anisotropy = 8
      if (name.startsWith('Noise') || name === 'Digital' || name === 'GroundScar')
        map.wrapS = map.wrapT = T.RepeatWrapping
      masks[name] = map
    }),
  )
  const { locks, shots } = collect(h)
  const wake = buildWake(h, shots, masks.InfoFace)
  const filter = scanFilter(h)
  const layers = new Layers(h, masks)
  const actions = cast(h, layers, locks, shots)
  const optics = refraction(h, filter, actions.strikes)
  const positions = locks.map(() => new T.Vector3())
  return {
    draw(f) {
      const { t } = f
      const visible = locks.filter(m => m.start <= t + 1e-6 && t + 1e-6 < m.release)
      filter.draw(
        f,
        visible.map((m, i) => m.sample(Math.min(t, h.release), positions[i])),
      )
      wake.draw(t)
      actions.draw(f)
      optics.draw(f)
    },
    dispose() {
      optics.dispose()
      actions.dispose()
      layers.dispose()
      wake.dispose()
      filter.dispose()
      for (const mask of Object.values(masks)) mask.dispose()
    },
  }
}
