import { castControls } from '../../stage/cast.ts'
import type { Host, Skill } from '../../stage/cast.ts'
import { drawBow } from './bow.ts'
import { drawFlower } from './flower.ts'
import { textures } from './materials.ts'
import { Motes } from './motes.ts'
import { drawWash } from './wash.ts'
import { drawScars } from './scar.ts'
import { Optics } from './optics.ts'
import { Stage } from './stage.ts'

export const parameters = [
  {
    id: 'budSize',
    label: 'Arrow blossom size',
    min: 0.5,
    max: 1.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.2,
  },
  {
    id: 'ribbonCurl',
    label: 'Vortex turns',
    min: 0.2,
    max: 1.7,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.2,
  },
  {
    id: 'arrowTrail',
    label: 'Arrow trail width',
    min: 0.3,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.2,
  },
  {
    id: 'petalDensity',
    label: 'Petal density',
    min: 40,
    max: 100,
    step: 5,
    value: 100,
    unit: '%',
    previewAt: 5.8,
  },
  {
    id: 'petalLength',
    label: 'Open petal length',
    min: 0.65,
    max: 1.25,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 9.3,
  },
  {
    id: 'flowerSpin',
    label: 'Flower rotation',
    min: -2,
    max: 2,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 9.3,
  },
  {
    id: 'burstMotes',
    label: 'Burst particles',
    min: 0,
    max: 1500,
    step: 50,
    value: 900,
    previewAt: 9.3,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const tex = await textures()
  const motes = new Motes()
  let stage: Stage | undefined
  let optics: Optics
  try {
    stage = new Stage(h, tex)
    optics = new Optics(stage)
  } catch (error) {
    stage?.dispose()
    for (const t of Object.values(tex)) t.dispose()
    throw error
  }
  const s = stage
  return {
    draw(frame) {
      const f = s.poseAt(frame)
      s.begin(f)
      drawWash(s)
      drawScars(s, f.marks.game?.x ?? s.t)
      drawBow(s)
      drawFlower(s)
      motes.draw(s)
      optics.draw(s, f)
      s.end()
    },
    dispose() {
      s.dispose()
      motes.dispose()
      optics.dispose()
      for (const t of Object.values(tex)) t.dispose()
    },
  }
}
