import { readFileSync } from 'node:fs'
import { link } from '@threert/authoring/link'
import { anchorTrail } from '../../src/webgpu/anchors/index.ts'
import { trail } from './trail.ts'

// Derive a socket-driven version in memory. Keep the data unmodified.
// A historical swept ribbon supplies the silhouette. The old cutting edge
// is now a narrow path beam along the real blade, never a camera-sized quad.
export function liveCrescent() {
  const source = JSON.parse(
    readFileSync(new URL('../workshop/crescent/Skill.library.json', import.meta.url), 'utf8'),
  )
  const root = source.effects[0]
  const binding = { type: 'point3', space: 'world', missing: 'drain' }
  const grip = { binding: 'grip' },
    tip = { binding: 'tip' }
  const wake = anchorTrail('tip', trail)
  function follow(name, space) {
    const { settings } = structuredClone(root.layers[name])
    settings.space = space
    settings.motion.position = [0, 0, 0]
    return { type: 'emitter', inputs: { position: tip }, settings }
  }
  const glint = follow('FallingSunTip', 'local')
  glint.settings.lifetime = 0.54
  glint.settings.startSize = 0.36
  const effect = {
    id: 'LiveVermilionSwallow',
    finish: 'idle',
    params: root.params,
    bindings: { grip: binding, tip: binding, ...wake.bindings },
    paths: { katana: { kind: 'line', from: grip, to: tip }, wake: wake.path },
    layers: {
      sweep: { type: 'ribbon', inputs: { from: grip, to: tip, width: 0.108, tint: [3.72, 0.145, 0.041] } },
      thread: {
        type: 'ribbon',
        inputs: { width: 0.029 },
        settings: {
          path: 'katana',
          segments: 3,
          material: 'GildedShard',
          bindings: { power: { param: 'power' }, heat: 0.91 },
        },
      },
      temper: {
        type: 'ribbon',
        inputs: { width: 0.314 },
        settings: {
          path: 'wake',
          segments: 34,
          material: 'VermilionEdge',
          bindings: {
            reach: 1.23,
            recede: -0.16,
            heat: 0.91,
            power: { param: 'power' },
            age: { particle: 'phase' },
          },
        },
      },
      glint,
      steel: follow('Steel', 'world'),
      petals: follow('Fall', 'world'),
    },
    timeline: {
      sweep: { kind: 'window', layer: 'sweep', duration: 0.52, tail: 0.192 },
      thread: { kind: 'window', layer: 'thread', duration: 0.52, tail: 0.117 },
      temper: { kind: 'window', layer: 'temper', duration: 0.52, tail: 0.083 },
      glint: { kind: 'burst', layer: 'glint', count: 1 },
      steel: { kind: 'burst', layer: 'steel', count: 5, start: 0.15 },
      petals: { kind: 'burst', layer: 'petals', count: 4, start: 0.174 },
    },
  }
  const materials = Object.fromEntries(
    ['VermilionEdge', 'FlameStar', 'GildedShard', 'WildPlum'].map(key => [key, source.materials[key]]),
  )
  const { document } = link(
    { globals: source.globals, materials, effects: [effect] },
    { meshes: new Set(), materials: new Map() },
  )
  const textures = [
    ...new Set(Object.values(materials).flatMap(m => Object.values(m.source.textures).map(s => s.resource))),
  ]
  return { name: 'live-anchors', document, textures }
}
