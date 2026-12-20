import { z } from 'zod'
import { id, vec3, curveIn, parameter, slot, names, nonemptyNames } from './core.ts'
import { pathSchema, surfacesSchema, behaviorsSchema, simulationSchema } from './simulation.ts'
import { dataSchema } from './data.ts'
import { emitterSchema } from './emitter.ts'
import { beamBindingSchema } from './ports.ts'

// The timeline uses integer microseconds. The upper limit rounds up to 2^53.
const seconds = z
  .number()
  .nonnegative()
  .lt(2 ** 53 / 1e6)
const interval = z
  .number()
  .min(0.5e-6)
  .lt(2 ** 53 / 1e6)
const fraction = z.number().min(0).max(1)
const absent = z.never().exactOptional()
const triple = (value: z.ZodNumber) => z.tuple([value, value, value])

const fromParameter = z.strictObject({ param: id })
const fromEvent = z.strictObject({ event: id })
const anchor = z.strictObject({ binding: id, offset: vec3.exactOptional() })
const pathPoint = z.strictObject({ path: id, at: fraction, offset: vec3.exactOptional() })
const point = z.union([vec3, anchor, pathPoint, fromParameter, fromEvent])
const direction = z.union([vec3, fromParameter, fromEvent])
const tint = z.union([triple(z.number().nonnegative()), fromParameter, fromEvent])
const linear = z.strictObject({ linear: z.array(z.tuple([seconds, z.number()])).min(2) })
const scalar = z.union([z.number(), fromParameter, fromEvent, linear])

const appearance = { tint: tint.exactOptional(), gain: scalar.exactOptional() }
const placement = { ...appearance, position: point.exactOptional() }
const endpoints = { ...appearance, from: point, to: point }

export const lightSchema = z.strictObject({
  color: triple(z.number().min(0).max(1e3)),
  intensity: z.number().min(0).max(1e4),
  radius: z.number().min(0.001).max(1e4),
  offset: triple(z.number().min(-1e4).max(1e4)).exactOptional(),
  envelope: z
    .strictObject({
      duration: z.number().min(1e-4).max(120),
      loop: z.boolean().exactOptional(),
      duringTail: z.enum(['hold', 'continue']).exactOptional(),
      curve: curveIn(0, 32),
    })
    .exactOptional(),
})

export const beamSettingsSchema = z.strictObject({
  path: id,
  material: id,
  bindings: names(beamBindingSchema).exactOptional(),
  segments: z.int().min(1).max(1024).exactOptional(),
  facing: z.enum(['camera', 'path']).exactOptional(),
  uv: z
    .strictObject({
      tileLength: z
        .float32()
        .gt(2 ** -150)
        .exactOptional(),
      offset: z.float32().exactOptional(),
      scroll: z.float32().exactOptional(),
    })
    .exactOptional(),
})

const arcSettings = z.union([
  z.strictObject({
    shape: z.literal('wire').exactOptional(),
    links: z.boolean().exactOptional(),
    surface: id.exactOptional(),
  }),
  z.strictObject({ shape: z.literal('column'), links: z.boolean().exactOptional(), surface: absent }),
])
const meshSettings = z.union([
  z.strictObject({
    shape: z.enum(['ring', 'reticle']),
    offset: vec3.exactOptional(),
    surface: id.exactOptional(),
  }),
  z.strictObject({ shape: z.literal('orb').exactOptional(), offset: vec3.exactOptional(), surface: absent }),
])

// Both ribbon layouts use the same tag. Keep them outside the discriminator
// so the emitter's motion, outputs and simulation are visited only once.
const tagged = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('emitter'),
    inputs: z.strictObject({ ...placement, direction: direction.exactOptional() }).exactOptional(),
    settings: emitterSchema,
    simulation: simulationSchema.exactOptional(),
  }),
  z.strictObject({
    type: z.literal('light'),
    inputs: z.strictObject(placement).exactOptional(),
    settings: lightSchema,
  }),
  z.strictObject({
    type: z.literal('arc'),
    inputs: z.strictObject({
      ...endpoints,
      width: scalar.exactOptional(),
      forks: scalar.exactOptional(),
      progress: scalar.exactOptional(),
      heat: scalar.exactOptional(),
    }),
    settings: arcSettings.exactOptional(),
  }),
  z.strictObject({
    type: z.literal('mesh'),
    inputs: z
      .strictObject({ ...placement, scale: scalar.exactOptional(), focus: scalar.exactOptional() })
      .exactOptional(),
    settings: meshSettings.exactOptional(),
  }),
])
export const layerSchema = z.union([
  tagged,
  z.strictObject({
    type: z.literal('ribbon'),
    settings: absent,
    inputs: z.strictObject({ ...endpoints, width: scalar, progress: absent }),
  }),
  z.strictObject({
    type: z.literal('ribbon'),
    settings: beamSettingsSchema,
    inputs: z.strictObject({
      ...appearance,
      width: scalar,
      progress: scalar.exactOptional(),
      from: absent,
      to: absent,
    }),
  }),
])

const timing = { layer: id, on: id.exactOptional(), start: seconds.exactOptional() }
const burst = { kind: z.literal('burst'), ...timing, count: z.int().positive() }
const window = { kind: z.literal('window'), ...timing, tail: seconds.exactOptional() }
const timed = { duration: interval.exactOptional(), until: absent }
const paired = { duration: absent, until: id }

export const trackSchema = z.union([
  z.strictObject({ ...burst, every: absent, duration: absent, until: absent }),
  z.strictObject({ ...burst, every: interval, ...timed }),
  z.strictObject({ ...burst, every: interval, ...paired }),
  z.strictObject({ ...window, ...timed }),
  z.strictObject({ ...window, ...paired }),
])

const closingSignals = z
  .array(id)
  .min(1)
  .refine(keys => new Set(keys).size === keys.length, 'expected distinct closing signals')
  .meta({ uniqueItems: true })
export const partSchema = z
  .strictObject({
    effect: id,
    signals: nonemptyNames(id).exactOptional(),
    on: id.exactOptional(),
    start: seconds.exactOptional(),
    until: z.union([id, closingSignals]).exactOptional(),
    stop: z.enum(['kill', 'drain']).exactOptional(),
    maxTail: seconds.exactOptional(),
    origin: point.exactOptional(),
    bindings: names(point).exactOptional(),
    parameters: names(z.union([z.number(), vec3, fromParameter, fromEvent])).exactOptional(),
  })
  .refine(p => p.stop !== 'kill' || p.maxTail === undefined, {
    path: ['maxTail'],
    message: 'kill has no tail',
  })
  .meta({
    not: { properties: { stop: { const: 'kill' }, maxTail: true }, required: ['stop', 'maxTail'] },
  })

const binding = z.strictObject({
  type: z.literal('point3'),
  space: z.literal('world'),
  missing: z.enum(['freeze', 'drain', 'kill']),
})
const header = {
  id,
  duration: interval.exactOptional(),
  finish: z.enum(['idle', 'manual']).exactOptional(),
  params: names(parameter).exactOptional(),
  bindings: names(binding).exactOptional(),
  signals: names(names(slot)).exactOptional(),
  paths: names(pathSchema).exactOptional(),
  surfaces: surfacesSchema.exactOptional(),
  behaviors: behaviorsSchema.exactOptional(),
  data: dataSchema.exactOptional(),
}

// Preserve named schema references in declarations. Expanding each use of a
// layer also expands every nested particle, motion and material type.
type Table<S extends z.ZodType> = z.ZodExactOptional<z.ZodRecord<typeof id, S>>
type DefinitionFields = typeof header & {
  parts: Table<typeof partSchema>
  layers: Table<typeof layerSchema>
  timeline: Table<typeof trackSchema>
}
const definition: z.ZodObject<DefinitionFields, z.core.$strict> = z.strictObject({
  ...header,
  parts: nonemptyNames(partSchema).exactOptional(),
  layers: names(layerSchema).exactOptional(),
  timeline: names(trackSchema).exactOptional(),
})

// Check only the root container here. The runtime compiler resolves names,
// units, resource dependencies, deadlines and parent-to-child interfaces.
type Fields = z.infer<typeof definition>
type Content = Required<Pick<Fields, 'layers' | 'timeline'>> | Required<Pick<Fields, 'parts'>>
type EffectSchema = typeof definition & z.ZodType<Fields & Content, z.input<typeof definition>>
const empty = { type: 'object', maxProperties: 0 }
const populated = { type: 'object', minProperties: 1 }
export const effectSchema: EffectSchema = definition
  .refine((value): value is Fields & Content => {
    const layers = value.layers && Object.keys(value.layers).length
    const tracks = value.timeline && Object.keys(value.timeline).length
    return layers ? !!tracks : !tracks && !!value.parts
  }, 'expected layers with matching timeline or a composition of parts')
  .meta({
    anyOf: [
      { required: ['layers', 'timeline'], properties: { layers: populated, timeline: populated } },
      { required: ['parts'], properties: { parts: true, layers: empty, timeline: empty } },
    ],
  })

export type EffectDefinition = z.infer<typeof effectSchema>
export type Layer = z.infer<typeof layerSchema>
export type Track = z.infer<typeof trackSchema>
export type BurstTrack = Extract<Track, { kind: 'burst' }>
export type WindowTrack = Extract<Track, { kind: 'window' }>
export type Signal = NonNullable<EffectDefinition['signals']>[string]
export type AnchorSource = z.infer<typeof anchor> | z.infer<typeof pathPoint>
export type Input = z.infer<typeof point> | z.infer<typeof scalar>
export type EffectPart = z.infer<typeof partSchema>
export type LightProfile = z.infer<typeof lightSchema>
export type BeamSettings = z.infer<typeof beamSettingsSchema>
