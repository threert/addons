import type { Host, Skill } from '../contract.ts'
import { drawBow } from './bow.ts'
import { drawFlower } from './flower.ts'
import { textures } from './materials.ts'
import { Motes } from './motes.ts'
import { drawWash } from './wash.ts'
import { drawScars } from './scar.ts'
import { Optics } from './optics.ts'
import { Stage } from './stage.ts'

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
