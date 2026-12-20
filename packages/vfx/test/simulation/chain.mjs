import { schema, emit } from './fixture.mjs'

export function chain() {
  const seed = emit({ onDeath: 'fall' }, { position: [0, 1, 0] }, { lifetime: 0.2 })
  const drop = emit(
    { contact: { surface: 'floor', response: 'kill', signal: 'land' } },
    { speed: [4, 4] },
    { lifetime: 0.5 },
  )
  drop.inputs = { position: { event: 'point' }, direction: [0, -1, 0] }
  const ring = emit({ onBirth: 'echo' }, { speed: [2, 2] }, { lifetime: 1 })
  ring.inputs = { position: { event: 'point' }, direction: { event: 'normal' } }
  return {
    id: 'Chain',
    signals: { fall: schema, land: schema, echo: schema },
    surfaces: { floor: { kind: 'plane' } },
    layers: { seed, drop, ring },
    timeline: {
      start: { kind: 'burst', layer: 'seed', count: 1 },
      middle: { kind: 'burst', layer: 'drop', count: 1, on: 'fall' },
      end: { kind: 'burst', layer: 'ring', count: 1, on: 'land' },
    },
  }
}
