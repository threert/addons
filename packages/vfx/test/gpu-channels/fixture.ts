import type { EffectDefinition } from '../../src/types.ts'
import { particle } from '../execution/fixture.ts'

export const registry = {
  hits: {
    fields: { spot: 'vec3', energy: 'float', serial: 'uint' },
    capacity: 257,
    lifetime: 0.5,
    overflow: 'drop-oldest',
  },
  trail: { fields: { serial: 'uint' }, capacity: 4, lifetime: 0.125, overflow: 'drop-newest' },
} as const
export const channelBursts = {
  Receiver: {
    flare: {
      channel: 'hits',
      source: 'shards',
      position: 'spot',
      gain: 'energy',
      track: 'echo',
    },
  },
}

function head() {
  const p = particle()
  p.startSize = 0.25
  delete p.output.size
  delete p.output.opacity
  return p
}

export function sender(): EffectDefinition {
  const shards = head()
  shards.motion.speed = [2, 2]
  return {
    id: 'Sender',
    finish: 'manual',
    params: { energy: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.875, read: 'once' } },
    signals: { impact: { point: 'point3', normal: 'direction3' } },
    surfaces: { wall: { kind: 'plane', normal: [0, 0, 1] } },
    layers: {
      shards: {
        type: 'emitter',
        settings: shards,
        inputs: { position: [0.625, 0, 0.2], gain: { param: 'energy' } },
        simulation: { hz: 120, contact: { surface: 'wall', response: 'kill', signal: 'impact' } },
      },
      sparks: { type: 'emitter', settings: head(), inputs: { position: { event: 'point' } } },
    },
    data: {
      channels: registry,
      emitters: {
        shards: {
          publish: {
            channel: 'hits',
            on: 'contact',
            data: {
              spot: { particle: 'position' },
              energy: { particle: 'gain' },
              serial: { particle: 'index' },
            },
          },
        },
        sparks: { publish: { channel: 'trail', on: 'birth', data: { serial: { particle: 'index' } } } },
      },
    },
    timeline: {
      launch: { kind: 'burst', layer: 'shards', count: 2 },
      reaction: { kind: 'burst', layer: 'sparks', on: 'impact', count: 3 },
    },
  }
}

export function receiver(): EffectDefinition {
  const sensor = head()
  const energy = { channel: 'hits', column: 'energy', source: 'shards', fallback: 0.125 }
  sensor.output.bindings = { power: energy }
  return {
    id: 'Receiver',
    finish: 'manual',
    signals: { message: { point: 'point3' } },
    layers: {
      sensor: { type: 'emitter', settings: sensor },
      flare: { type: 'emitter', settings: head(), inputs: { position: { event: 'point' } } },
    },
    data: {
      channels: { hits: registry.hits },
      emitters: {
        sensor: {
          updateMode: 'frame',
          attributes: {
            work: { type: 'float', init: 0, update: { add: [{ attribute: 'work' }, energy] } },
            ordinal: { type: 'uint', init: 7, update: { channel: 'hits', column: 'serial', fallback: 19 } },
          },
          outputs: { offset: { channel: 'hits', column: 'spot', fallback: [0, 0, 0] } },
        },
        flare: { attributes: { local: { type: 'uint', init: { particle: 'index' } } } },
      },
    },
    timeline: {
      watch: { kind: 'burst', layer: 'sensor', count: 1 },
      echo: { kind: 'burst', layer: 'flare', on: 'message', count: 2 },
    },
  }
}
