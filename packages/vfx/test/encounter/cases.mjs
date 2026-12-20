import { readFileSync } from 'node:fs'
import { link } from '@threert/authoring/link'
import { planStateless } from '../../src/index.ts'

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

// Glass and dust are ordinary, random-access burst effects. World contacts
// retain the signal-driven service definition.
export function definitions() {
  const arsenal = json('../material-transmission/Arsenal.library.json')
  const source = json('../fixtures/samples/impact-field/ImpactField.library.json')
  const ward = link(
    {
      ...arsenal,
      materials: { PrismWard: arsenal.materials.PrismWard },
      effects: arsenal.effects.filter(e => e.id === 'Ward'),
    },
    { materials: new Map(), meshes: new Set(['CrystalShield']) },
  )
  const impacts = link(source)
  const dust = source.effects.find(e => e.id === 'ImpactStep').layers.Dust.settings
  const { limit, ...motion } = dust.motion
  function bank(startColor, speed) {
    return {
      type: 'emitter',
      settings: {
        ...dust,
        startColor,
        startSize: [0.53, 0.98],
        motion: { ...motion, speed, shape: { ...motion.shape, radius: 0.26 } },
        output: { ...dust.output },
      },
    }
  }
  const fog = link({
    materials: { StoneSteam: source.materials.StoneSteam },
    effects: [
      {
        id: 'Vapour',
        finish: 'idle',
        layers: {
          dawn: bank([1, 0.28, 0.07, 0.93], [0.48, 1.2]),
          dusk: bank([0.035, 0.77, 1.4, 0.87], [0.19, 0.84]),
        },
        timeline: {
          a: { kind: 'burst', layer: 'dawn', count: 9 },
          b: { kind: 'burst', layer: 'dusk', count: 9 },
        },
      },
    ],
  })
  const plans = [
    planStateless(ward.effects.get('Ward')),
    planStateless(fog.effects.get('Vapour'), { maxPlays: 12 }),
  ]
  return { ward: ward.document, impacts: impacts.document, fog: fog.document, plans }
}
