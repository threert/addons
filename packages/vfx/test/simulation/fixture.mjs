import { spec as surface } from '../spec.ts'
import { compileEffect, createPath, createSimulation, createSurfaces } from '../../src/index.ts'
import { createFields } from '../../src/data/fields.ts'

export const resources = { materials: new Map([['Ink', surface('Ink', [])]]), meshes: new Set() }
export const schema = { point: 'point3', normal: 'direction3' }
export const emit = (simulation = {}, motion = {}, settings = {}) => ({
  type: 'emitter',
  simulation,
  settings: {
    lifetime: 2,
    startSize: 1,
    startColor: [1, 1, 1, 1],
    space: 'world',
    motion: {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      shape: { kind: 'point' },
      speed: [0, 0],
      gravity: [0, 0, 0],
      startRotation: [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
      angularVelocity: [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
      ...motion,
    },
    output: { material: 'Ink', shape: { kind: 'sprite' } },
    ...settings,
  },
})
export const definition = (layer = emit(), changes = {}) => ({
  id: 'Sim',
  layers: { spark: layer },
  timeline: { launch: { kind: 'burst', layer: 'spark', count: 1 } },
  ...changes,
})
export const scene = {
  surfaces: { floor: { kind: 'plane' } },
  signals: { born: schema, land: schema, expired: schema },
}
export const burst = (options = {}) => ({
  id: '$play/launch/0',
  eventId: '$play',
  track: 'launch',
  layer: 'spark',
  count: 1,
  index: 0,
  start: 0,
  end: 2,
  lifetime: 2,
  position: [0, 0, 0],
  tint: [1, 1, 1],
  gain: 1,
  ...options,
})
export function open(t, doc, options = {}) {
  const program = compileEffect(doc, resources)
  const simulation = createSimulation(program, options)
  const surfaces = createSurfaces(program.surfaces, options.surfaces)
  const fields = createFields(program.definition.data?.fields ?? {}, options.fields ?? [])
  const paths = Object.fromEntries(
    Object.entries(program.definition.paths ?? {}).map(([id, spec]) => [id, createPath(spec)]),
  )
  const inputs = { surfaces, fields, paths, bindings: options.bindings }
  t.after(() => {
    simulation?.dispose()
    surfaces.dispose()
  })
  return { program, simulation, inputs, run: (time, b) => simulation.advance(time, [b], inputs) }
}
