import { readFileSync } from 'node:fs'
import { link, report } from '@threert/authoring/link'

const source = JSON.parse(
  readFileSync(new URL('../bsdf-glass/Crystal.library.json', import.meta.url), 'utf8'),
)
const guard = source.effects[0]
// Force only the vapour to retain particle state. Leave both material definitions intact.
guard.layers.mist.simulation = { hz: 120, behaviors: [{ kind: 'drag', rate: 0.72 }] }
guard.layers.lamp = {
  type: 'light',
  settings: { color: [1, 0.25, 0.08], intensity: 1, radius: 0.75 },
  inputs: { gain: 0.6 },
}
guard.timeline.flash = { kind: 'window', layer: 'lamp', duration: 1.3 }
export const linked = link(source, { materials: new Map(), meshes: new Set(['CrystalPlate']) })
export function forecast(mode, lobes) {
  return report(linked, {
    device: {
      capabilities: { compute: true, webgpu: true },
      maxPlays: 1,
      pool: { mode },
      materialBudget: { materials: { Crystal: { lobes } } },
    },
  })
}
