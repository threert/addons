import type { EffectDefinition, Vec3 } from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'

export const rows = [
  { value: 1.5, tint: [1, 0.125, 0.25] as Vec3, id: 0xffffffff, unused: 1 },
  { value: 2.5, tint: [0.25, 1, 0.5] as Vec3, id: 0x80000001, unused: 2 },
  { value: 3.5, tint: [0.75, 0.125, 1] as Vec3, id: 17, unused: 3 },
]
export function inputs(): EffectDefinition {
  const profile = particle()
  const latest = { channel: 'cue', column: 'level', fallback: 0.125 } as const
  const lead = { ...latest, source: 'lead', fallback: 0.25 } as const
  const table = { table: 'sequence', column: 'value', row: 'batch' } as const
  profile.output.bindings = { gain: { add: [table, lead] } }
  return {
    id: 'InputProbe',
    layers: { dots: { type: 'emitter', settings: profile } },
    timeline: { repeat: { kind: 'burst', layer: 'dots', start: 0, count: 5, every: 0.05, duration: 0.2 } },
    data: {
      tables: { sequence: { value: 'float', tint: 'vec3', id: 'uint', unused: 'float' } },
      channels: {
        cue: {
          fields: { level: 'float', axis: 'vec3', serial: 'uint' },
          capacity: 3,
          lifetime: 0.125,
          overflow: 'drop-oldest',
        },
      },
      emitters: {
        dots: {
          attributes: {
            row: { type: 'uint', init: { table: 'sequence', column: 'id', row: 'particle' } },
            track: { type: 'float', init: table },
            last: { type: 'float', init: 0, update: latest },
            lead: { type: 'float', init: 0, update: lead },
            serial: { type: 'uint', init: 0, update: { channel: 'cue', column: 'serial', fallback: 31 } },
          },
          outputs: {
            tint: { table: 'sequence', column: 'tint', row: 'particle' },
            size: table,
            gain: { add: [latest, { ...lead, fallback: 2 }] },
            offset: { channel: 'cue', column: 'axis', source: 'lead', fallback: [-0.25, 0, 0] },
          },
        },
      },
    },
  }
}
