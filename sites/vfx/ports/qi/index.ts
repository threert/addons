import type { Host, Skill } from '../contract.ts'
import { loadInlay } from './inlay.ts'
import { spall } from './spall.ts'
import { seams } from './seam.ts'
import { loadFlow } from './flow.ts'
import { strike } from './strike.ts'
import { trench } from './trench.ts'
import { loadTextures } from './textures.ts'
import { SolarState } from './state.ts'
import { solarMesh } from './mesh.ts'
import { optics } from './optics.ts'
import { radiance } from './radiance.ts'

export async function create(h: Host): Promise<Skill> {
  const q = new SolarState(h)
  const [stream, maps, flow] = await Promise.all([solarMesh(h), loadTextures(), loadFlow()])
  const [scars, inlay] = await Promise.all([
    seams(h, maps.GroundScar),
    loadInlay(h, maps.RiftGrain, maps.GroundScar),
  ])
  const path = trench(h, maps.GroundScar)
  const lights = radiance(h)
  const lens = optics(h, stream.eyeDepth, flow)
  const quarry = spall(h, [...scars.sites, ...inlay.sites], maps.RiftGrain)
  const hits = strike(h, maps, stream.eyeDepth, lens.trace, quarry)
  return {
    draw(f) {
      q.update(f)
      // The densely overlapping intake threads need a smaller halo around
      // the hand-held core so the fine, bright edges remain legible.
      h.root.userData.bloom = q.active && !q.fire ? 0.072 : undefined
      stream.show(q.active, q.fire)
      if (q.active) {
        stream.origin.copy(q.emitter)
        stream.basis.copy(q.basis)
        stream.clock.copy(q.clock)
        stream.span.copy(q.span)
      }
      lights.draw(f, q)
      lens.draw(f, q)
      hits.draw(f)
      inlay.draw(f.t)
      scars.draw(f)
      path.draw(f.t)
      lens.finish()
    },
    dispose() {
      h.root.userData.bloom = undefined
      path.dispose()
      scars.dispose()
      inlay.dispose()
      hits.dispose()
      quarry.dispose()
      lens.dispose()
      lights.dispose()
      stream.dispose()
      flow.dispose()
      for (const t of Object.values(maps)) t.dispose()
    },
  }
}
