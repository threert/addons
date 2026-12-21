import { z } from 'zod'
import { validateBehaviorLibrary, EffectError } from '@threert/vfx/authoring'
import { id } from './core.ts'

const key = id.max(16).meta({ type: 'string' })
const coordinate = z.number().min(-1e6).max(1e6)
const vector = z.tuple([coordinate, coordinate, coordinate])
const point = z.union([vector, id]).describe('World-space point in metres or a key in the anchor table.')
const signed = z.number().min(-10000).max(10000)
const positive = z.number().min(0.001).max(10000)
const magnitude = z.number().min(0).max(10000)
const dim = z.int().min(3).max(24)
const use = z.union([id, z.strictObject({ module: id, weight: z.number().min(0).max(16) })])
const useList = z.array(use).min(1).max(16)
const moduleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('stack'),
    combine: z
      .enum(['sum', 'average'])
      .describe('Sum weighted accelerations or divide by the total weight before applying the local cap.'),
    use: useList.describe('Module inputs read the same particle snapshot. Dependencies may be shared.'),
    maxAcceleration: positive
      .exactOptional()
      .describe('Cap this branch in metres per second squared before its parent applies its weight.'),
  }),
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
const program = z.strictObject({
  capacity: z.int().min(1).max(32768),
  maxSpeed: positive,
  maxAcceleration: positive,
  use: useList,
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
    try {
      validateBehaviorLibrary(document)
    } catch (error) {
      if (!(error instanceof EffectError)) throw error
      const path = error.pointer
        .split('/')
        .slice(1)
        .map(part => (/^\d+$/.test(part) ? Number(part) : part.replaceAll('~1', '/').replaceAll('~0', '~')))
      ctx.addIssue({ code: 'custom', path, message: error.expected })
    }
  })

export type BehaviorLibrarySource = z.infer<typeof behaviorLibrarySchema>
