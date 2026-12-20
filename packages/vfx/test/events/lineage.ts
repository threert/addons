import { compileEffect, VfxPlayer, type EmitterData } from '../../src/index.ts'
import { chain } from '../lifecycle/effect.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'

export const surface = spec('frost', ['reading'])
export const playback = { origin: [0.2, -0.4, 0], seed: 0x8303a2f1 } as const
export const launchTime = 12.003456

/** Direct birth, death, then a second generation from a generated child.
 * Distinct random streams make a flattened ordinal or unstable seed observable. */
export function lineage() {
  const doc = chain()
  doc.timeline!.launch.start = launchTime
  const { flash } = doc.layers!
  if (flash.type !== 'emitter') throw Error('Expected a flash emitter')
  doc.signals!.echo = { point: 'point3', normal: 'direction3' }
  flash.simulation = { hz: 120, onBirth: 'echo' }
  doc.layers!.echo = { type: 'emitter', settings: particle(), inputs: flash.inputs, simulation: { hz: 120 } }
  doc.timeline!.halo = { kind: 'burst', layer: 'echo', on: 'echo', count: 2 }
  const emitters: Record<string, EmitterData> = {}
  for (const key of ['flash', 'embers', 'echo']) {
    const layer = doc.layers![key]
    if (layer.type !== 'emitter') throw Error('Expected a child emitter')
    layer.settings.motion.speed = [0.25, 1.75]
    layer.settings.lifetime = [0.36, 0.72]
    layer.settings.startSize = [0.1, 0.22]
    layer.settings.output.bindings = { reading: { particle: 'index' } }
    emitters[key] = {
      updateMode: 'fixed',
      attributes: {
        ordinal: { type: 'uint', init: { particle: 'index' } },
        direction: { type: 'vec3', init: { particle: 'normal' } },
        current: { type: 'uint', init: 99, update: { particle: 'index' } },
      },
      outputs: { gain: { add: [1, { particle: 'index' }] } },
    }
  }
  doc.data = { emitters }
  return doc
}

export function reference(doc = lineage()) {
  const program = compileEffect(doc, { materials: new Map([['frost', surface]]), meshes: new Set() })
  const player = new VfxPlayer()
  const handle = player.play(program, playback)
  function rows(key: string) {
    const frame = handle.frame
    return frame.bursts
      .filter(b => b.layer === key)
      .flatMap(b =>
        Array.from({ length: b.count }, (_, i) => ({
          burst: b,
          index: i,
          pose: frame.simulation!.particle(b, i)!,
          data: frame.data!.particle(b, i)!,
        })),
      )
  }
  return { doc, program, player, handle, rows }
}
