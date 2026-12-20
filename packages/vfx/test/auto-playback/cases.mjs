import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { fileURLToPath } from 'node:url'
import { compileLibrary, snapshotSpec } from '../../src/index.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { link } from '@threert/authoring/link'
import { groups } from '../project-library/cases.mjs'

export const here = fileURLToPath(new URL('.', import.meta.url))
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

// Frozen mixed-playback expectations. These lists are used only to
// check the runtime's choice, never to prepare or filter an effect.
const project = {
  FX_Qigong_ChargeCore_Excerpt: [3, 'Flare GlowWide CoreHot'],
  FX_Qigong_ChargeCore: [9, 'Flare Arcs Rim ShellDark RimCool Shell GlowWide CoreHot CoreSolid'],
  FX_Qigong_Muzzle: [8, 'RingA BackGust Flash Flare RingCyan'],
  gateFold: [8, 'foldNight foldNacre foldOrbit foldHalo lastMeridian lastPoint lastTurn'],
  gateOrrery: [
    39,
    'unfoldNight holdNight unfoldNacre holdNacre unfoldOrbit holdOrbit unfoldHalo holdHalo ' +
      'firstSlit firstRay firstDust hour12 compass0 hour1 hour2 hour3 compass3 hour4 hour5 hour6 compass6 ' +
      'hour7 hour8 hour9 compass9 hour10 hour11 perigee counterRing haze0 haze1 haze2 haze3',
  ],
  FX_Starblade_GroundArc: [4, 'Arcs Cracks GroundGlow Sparks'],
  FX_Starblade_Slash: [8, 'WhirlInner CutsDark Cuts Whirl CutsWide'],
  StormLoom_Bloom: [16, 'glint afterImage iris needles lift'],
}
const workshop = {
  crescent: [21, 'FallingSun FlyingSwallow Eclipse Sheath Heel Crossing Pierce HeelReflection Afterglow'],
  core: [
    18,
    'stillWater breath inhaling undertow engravedJade moonPearl firstLight fault shortFlash crest outgoing reflected twinMoon afterglow',
  ],
  rune: [
    14,
    'scar ephemeris pressure solstice helices spindle obsidian offering ejecta emberRain contact coronaFlash',
  ],
  rift: [7, 'eventHorizon plasmaWake plasmaReflection collapse firstSpark infall'],
}

function reference(name, doc, [expected, keys]) {
  const emitters = Object.keys(doc.layers).filter(k => doc.layers[k].type === 'emitter')
  const instant = keys.split(' ')
  assert.equal(emitters.length, expected, name)
  assert.equal(new Set(instant).size, instant.length)
  assert(
    instant.every(k => emitters.includes(k)),
    name,
  )
  return { name, doc, instant, resident: emitters.filter(k => !instant.includes(k)) }
}

export function fixtures() {
  const { docs, libs } = groups().find(group => group.id === 'main')
  const meshes = new Set(),
    materials = new Map()
  for (const lib of libs) {
    for (const k of Object.keys(lib.meshes)) meshes.add(k)
    for (const [k, look] of Object.entries(lib.materials)) {
      const path = '/materials/' + k
      materials.set(k, snapshotSpec(materialSpec(look, path), path))
    }
  }
  const programs = new Map()
  const game = Object.entries(project).map(([name, spec]) => {
    const doc = docs.find(d => d.id === name)
    assert(doc, name)
    const program = compileLibrary([doc], { meshes, materials }).get(name)
    programs.set(name, program)
    return { ...reference(name, doc, spec), times: [0.1, 0.233, 0.517, 0.781], peak: 0.233 }
  })
  const local = Object.entries(workshop).map(([name, spec]) => {
    const { times, peak } = read('../workshop/' + name + '/notes.json')
    const source = read('../workshop/' + name + '/Skill.library.json')
    const { document, effects } = link(source, { meshes, materials: new Map() })
    assert.equal(document.effects.length, 1)
    assert.equal(document.globals.power.default, 0.75)
    const doc = document.effects[0]
    programs.set(doc.id, effects.get(doc.id))
    const textures = [
      ...new Set(
        Object.values(document.materials).flatMap(p =>
          Object.values(p.source.textures ?? {}).map(slot => slot.resource),
        ),
      ),
    ].sort()
    return { ...reference(name, doc, spec), document, times, peak, textures }
  })
  return { game, local, programs }
}
