import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Skill } from '../../stage/cast.ts'
import { Layer, streams } from './shared.ts'
import { Trace } from './timeline.ts'
import { portal } from './portal.ts'
import { meteors } from './meteors.ts'
import { emitters } from './particles.ts'
import { optics } from './optics.ts'

export const parameters = [
  {
    id: 'scopeSize',
    label: 'Aiming lens size',
    min: 0.6,
    max: 1.15,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 0.7,
  },
  {
    id: 'riftSize',
    label: 'Rift diameter',
    min: 0.65,
    max: 1.25,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.15,
  },
  {
    id: 'riftSparks',
    label: 'Opening sparks',
    min: 0,
    max: 2,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 3.15,
  },
  {
    id: 'meteorDensity',
    label: 'Small meteors',
    min: 0,
    max: 100,
    step: 5,
    value: 100,
    unit: '%',
    previewAt: 6.4,
  },
  {
    id: 'meteorSize',
    label: 'Meteor size',
    min: 0.4,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 6.4,
  },
  {
    id: 'impactSize',
    label: 'Impact radius',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 6.4,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const layer = new Layer()
  layer.root.name = 'Sky Rift'
  const loader = new T.TextureLoader()
  let aborted = false
  async function map(file: string) {
    const tex = await loader.loadAsync('fx/rift/' + file)
    tex.name = 'Sky | ' + file
    if (aborted) tex.dispose()
    else layer.textures.add(tex)
    return tex
  }
  try {
    const trace = new Trace(h)
    const [data, sky, atlas] = await Promise.all([streams(), map('sky.png'), map('fx.png')])
    const drawSky = portal(layer, trace, data, sky)
    const streaks = meteors(layer, trace)
    const sparks = emitters(layer, h, trace, atlas)
    const cameraFX = optics(layer, trace)
    h.root.add(layer.root)
    return {
      draw(f) {
        const moment = trace.trace(f)
        drawSky(moment)
        streaks(moment)
        sparks(moment)
        cameraFX(moment)
      },
      dispose() {
        layer.dispose()
      },
    }
  } catch (error) {
    aborted = true
    layer.dispose()
    throw error
  }
}
