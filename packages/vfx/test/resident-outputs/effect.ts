import type { EffectDefinition, MaterialProgramSpec } from '../../src/types.ts'
import { spec } from '../spec.ts'

export const streams = Array.from(
  { length: 8 },
  (_, i) => ({ attribute: 'weight' + i, type: 'float', stage: 'vertex' }) as const,
)
export const wing: MaterialProgramSpec = {
  ...spec('WingInk', ['gain', 'power']),
  requirements: { outputs: ['mesh'], semantics: ['tint'], attributes: ['position'], streams },
}
export const ray = spec('RayInk', ['power', 'gain'])

/** Extend the unchanged flock recipe with three views on its original rows. */
export function multiFlock(source: EffectDefinition) {
  const doc = structuredClone(source)
  const layer = doc.layers!.birds
  if (layer.type !== 'emitter') throw Error('Expected Flock')
  doc.data = {
    emitters: {
      birds: {
        attributes: {
          rank: { type: 'float', init: { particle: 'index' } },
          amount: { type: 'float', init: { add: [0.35, { mul: [0.0001, { particle: 'index' }] }] } },
        },
      },
    },
  }
  const { settings } = layer
  settings.output.sort = { by: 'distance' }
  settings.outputs = {
    wings: {
      material: wing.id,
      shape: { kind: 'mesh', mesh: 'Wing' },
      sort: { by: 'attribute', attribute: 'rank' },
      bindings: { gain: { attribute: 'amount' }, power: { particle: 'age' } },
      hinge: {
        axis: [1, 0, 0],
        angle: [
          [0, -0.15],
          [1, 0.15],
        ],
      },
    },
    rays: {
      material: ray.id,
      shape: { kind: 'stretched', length: 1.8, speed: 0.05 },
      sort: { by: 'distance', order: 'ascending' },
      bindings: { power: { attribute: 'amount' }, gain: { particle: 'age' } },
    },
    disabled: { material: 'FlockInk', shape: { kind: 'sprite' }, visible: false },
  }
  return doc
}

export const feedbackRegistry = {
  messages: { fields: { energy: 'float' }, capacity: 64, lifetime: 0.25, overflow: 'drop-oldest' },
} as const

/** Publish at birth. Both receiving views point at one device read. */
export function feedback(source: EffectDefinition) {
  const doc = multiFlock(source)
  const layer = doc.layers!.birds
  if (layer.type !== 'emitter') throw Error('Expected Flock')
  doc.data!.channels = feedbackRegistry
  doc.data!.emitters!.birds.publish = { on: 'birth', channel: 'messages', data: { energy: 0.625 } }
  const { wings, rays } = layer.settings.outputs!
  wings.bindings!.power = { add: [0.5, { channel: 'messages', column: 'energy', fallback: 0.0625 }] }
  rays.bindings!.gain = { add: [0.5, { fallback: 0.0625, column: 'energy', channel: 'messages' }] }
  return doc
}

/** Both views reuse the native collision → named event → child path. */
export function multiImpact(source: EffectDefinition) {
  const doc = structuredClone(source)
  const layer = doc.layers!.embers
  if (layer.type !== 'emitter') throw Error('Expected ImpactBloom')
  const { settings } = layer
  settings.output.sort = { by: 'distance' }
  settings.outputs = {
    echo: { ...structuredClone(settings.output), scale: 0.65, sort: { by: 'distance', order: 'ascending' } },
  }
  return doc
}
