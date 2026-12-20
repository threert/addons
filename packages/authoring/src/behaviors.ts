import { z } from 'zod'
import { id } from './core.ts'

const key = id.max(16).meta({ type: 'string' })
const coordinate = z.number().min(-1e6).max(1e6)
const vector = z.tuple([coordinate, coordinate, coordinate])
const point = z.union([vector, id]).describe('World-space point in metres or a key in the anchor table.')
const signed = z.number().min(-10000).max(10000)
const positive = z.number().min(0.001).max(10000)
const magnitude = z.number().min(0).max(10000)
const dim = z.int().min(3).max(24)
const moduleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('swarm'),
    radius: positive,
    spacing: positive,
    separation: magnitude,
    alignment: magnitude,
    cohesion: magnitude,
    buckets: z.tuple([dim, dim, dim]).describe('Hash dimensions. World distances do not wrap.'),
    viewCos: z.number().min(-1).max(1).exactOptional(),
    maxCandidates: z.int().min(1).max(32767).exactOptional().describe('Omit for an exact search.'),
  }),
  z.strictObject({
    kind: z.literal('arrive'),
    target: point,
    speed: magnitude,
    slowRadius: positive,
    stopRadius: magnitude.exactOptional(),
    response: positive,
  }),
  z.strictObject({
    kind: z.literal('vortex'),
    from: point,
    to: point,
    radius: positive,
    swirl: signed,
    pull: signed,
    lift: signed,
  }),
  z.strictObject({
    kind: z.literal('avoid'),
    from: point,
    to: point,
    radius: positive,
    clearance: positive,
    anticipation: z.number().min(0).max(10),
    strength: magnitude,
  }),
  z.strictObject({
    kind: z.literal('surface'),
    point,
    normal: vector
      .refine(n => Math.hypot(...n) >= 1e-6, 'Expected a normal of length at least 0.000001')
      .meta({ not: { const: [0, 0, 0] } }),
    height: signed,
    stiffness: magnitude,
    damping: magnitude,
  }),
])
const use = z.union([id, z.strictObject({ module: id, weight: z.number().min(0).max(16) })])
const program = z.strictObject({
  capacity: z.int().min(1).max(32768),
  maxSpeed: positive,
  maxAcceleration: positive,
  use: z.array(use).min(1).max(16),
})
const anchors = z
  .record(id, vector)
  .refine(v => Object.keys(v).length <= 32, 'Expected at most 32 anchors')
  .meta({ maxProperties: 32 })
const modules = z
  .record(id, moduleSchema)
  .refine(v => Object.keys(v).length >= 1 && Object.keys(v).length <= 64, 'Expected 1 to 64 modules')
  .meta({ minProperties: 1, maxProperties: 64 })
const programs = z
  .record(key, program)
  .refine(v => Object.keys(v).length >= 1 && Object.keys(v).length <= 32, 'Expected 1 to 32 programs')
  .meta({ minProperties: 1, maxProperties: 32 })

/** Pure authoring document. Shader bodies are supplied only by the host registry. */
export const behaviorLibrarySchema = z
  .strictObject({
    format: z.literal('threert.behaviors/1'),
    id: key,
    anchors: anchors.exactOptional(),
    modules,
    programs,
  })
  .superRefine((document, ctx) => {
    for (const [id, m] of Object.entries(document.modules)) {
      const issue = (name: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: ['modules', id, name], message })
      if (m.kind === 'swarm' && m.spacing > m.radius) issue('spacing', 'Spacing must fit in the neighborhood')
      if (m.kind === 'arrive' && Math.fround(m.stopRadius ?? 0) >= Math.fround(m.slowRadius))
        issue('stopRadius', 'Stop radius must be below slow radius in f32')
      for (const [name, value] of Object.entries(m)) {
        if (name !== 'kind' && typeof value === 'string' && !Object.hasOwn(document.anchors ?? {}, value))
          issue(name, 'Unknown behavior anchor ' + value)
      }
    }
    for (const [name, p] of Object.entries(document.programs)) {
      let hasSwarm = false
      for (const [i, ref] of p.use.entries()) {
        const key = typeof ref === 'string' ? ref : ref.module
        const path = ['programs', name, 'use', i]
        if (!Object.hasOwn(document.modules, key)) {
          ctx.addIssue({ code: 'custom', path, message: 'Unknown behavior module ' + key })
          continue
        }
        const m = document.modules[key]
        if (m.kind !== 'swarm') continue
        if (hasSwarm)
          ctx.addIssue({
            code: 'custom',
            path,
            message: 'Only one neighborhood query is allowed per program',
          })
        hasSwarm = true
        if (p.capacity * Math.min(p.capacity - 1, m.maxCandidates ?? 32767) > 2 ** 26)
          ctx.addIssue({
            code: 'custom',
            path: ['programs', name, 'capacity'],
            message: 'Reduce capacity or set maxCandidates',
          })
      }
    }
  })

export type BehaviorLibrarySource = z.infer<typeof behaviorLibrarySchema>
