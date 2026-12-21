import * as T from 'three/webgpu'
import type { Host, Skill } from '../contract.ts'
import { Layer, streams } from './shared.ts'
import { Trace } from './timeline.ts'
import { portal } from './portal.ts'
import { meteors } from './meteors.ts'
import { emitters } from './particles.ts'
import { optics } from './optics.ts'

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
