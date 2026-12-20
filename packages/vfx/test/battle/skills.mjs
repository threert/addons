import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prepare } from '../workshop/cases.mjs'
import { liveCrescent } from '../live-anchors/crescent.mjs'
import { arena } from '../live-anchors/arena.mjs'
import { variantProfileSchema } from '@threert/authoring'
import { prepareVariantBuild } from '../../src/index.ts'

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
export function lineup() {
  const reduced = read('../workshop/reduced.json')
  const protectedLayers = {
    sword: ['sweep', 'temper'],
    core: ['moonPearl', 'outgoing'],
    rune: ['spindle', 'solstice'],
    rift: ['eventHorizon'],
  }
  const rows = [{ ...liveCrescent(), name: 'sword' }, ...['core', 'rune', 'rift'].map(prepare)]
  // Project the calendar instead of drawing its flat disc. Preserve its graph,
  // constants, texture slots and authored phase curves.
  const { materials, effects } = rows[2].document
  const { settings } = effects[0].layers.ephemeris
  const { render, source } = materials[settings.output.material]
  const projection = {
    source: { ...source, domain: 'decal' },
    render,
    lifetime: settings.lifetime,
    diameter: settings.startSize,
    size: settings.output.size,
    opacity: settings.output.opacity,
    wake: settings.output.bindings.wake.curve,
    flare: settings.output.bindings.flare.curve,
  }
  const skills = rows.map(({ name, document }) => {
    const [{ id, layers }] = document.effects
    const full = Object.keys(layers).filter(key => name !== 'rune' || key !== 'ephemeris')
    const low =
      name === 'sword'
        ? ['sweep', 'thread', 'temper', 'glint']
        : reduced[name].filter(key => full.includes(key))
    const profile = variantProfileSchema.parse({
      entries: [id],
      tiers: [
        { id: 'Full', keepLayers: { [id]: full } },
        { id: 'Reduced', keepLayers: { [id]: low } },
      ],
    })
    for (const tier of profile.tiers) {
      const b = prepareVariantBuild(document.effects, { ...profile, tier: tier.id })
      const keys = Object.keys(b.definitions[0].layers)
      assert.deepEqual(keys.sort(), tier.keepLayers[id].toSorted())
      assert(protectedLayers[name].every(key => keys.includes(key)))
    }
    return { name, effect: id, document, profile, protectedLayers: protectedLayers[name] }
  })
  return { skills, projection, tip: arena().tip, rows }
}
