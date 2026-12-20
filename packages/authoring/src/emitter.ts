import { z } from 'zod'
import { curveIn, id, names } from './core.ts'
import { beamBindingSchema, materialBindingSchema } from './ports.ts'

// Source units are seconds, metres and radians. Motion is sampled in float32.
const scalar = z.float32()
// A separate root keeps the numeric type next to the minimum when the
// JSON Schema exporter stores repeated nodes as references.
const nonnegative = z.float32().nonnegative()
const ratio = scalar.min(0).max(1)
const space = z.enum(['local', 'world'])
const triple = (v: z.ZodNumber) => z.tuple([v, v, v])
const vector = triple(scalar)
const interval = (v: z.ZodNumber) => z.tuple([v, v]).refine(([min, max]) => min <= max, 'Expected [min, max]')
const range = interval(scalar)
const axes = z.tuple([range, range, range])
const rotation = z
  .tuple([scalar, scalar, scalar, scalar])
  .refine(q => Math.hypot(...q) >= 1e-8, 'Expected a nondegenerate quaternion')
  .meta({ not: { const: [0, 0, 0, 0] }, description: 'Quaternion [x, y, z, w]. Normalized by the runtime.' })

const basis = { offset: vector, angles: vector, scale: vector }
const shell = { ...basis, radius: nonnegative, thickness: ratio }
const arc = scalar.min(0).max(2 * Math.PI)
const spawnShape = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('point') }),
  z.strictObject({ kind: z.literal('box'), ...basis }),
  z.strictObject({ kind: z.literal('sphere'), ...shell }),
  z.strictObject({ kind: z.literal('circle'), ...shell, arc }),
  z.strictObject({ kind: z.literal('cone'), ...shell, arc, angle: scalar.min(0).max(Math.PI / 2) }),
])

const sweepBase = {
  wobble: scalar.min(0).max(1e4),
  cycle: z
    .strictObject({
      period: interval(scalar.min(0.001).max(120)),
      repeat: z.boolean(),
    })
    .exactOptional(),
}
const turns = scalar.min(-1e3).max(1e3)
const sweep = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('stream'),
    ...sweepBase,
    length: scalar.min(0).max(1e5),
    turns,
    expand: scalar.min(-1).max(1e3),
  }),
  z.strictObject({ kind: z.literal('converge'), ...sweepBase, turns, power: scalar.min(1).max(64) }),
  z.strictObject({ kind: z.literal('burst'), ...sweepBase, drag: scalar.min(0).max(1e4) }),
  z.strictObject({ kind: z.literal('wake'), ...sweepBase }),
])

export const motionSchema = z
  .strictObject({
    position: vector,
    rotation,
    shape: spawnShape,
    speed: range,
    startRotation: axes,
    angularVelocity: axes,
    gravity: vector,
    velocity: z
      .strictObject({
        linear: vector,
        orbital: vector,
        center: vector,
        radial: scalar,
        multiplier: scalar,
      })
      .exactOptional(),
    limit: z
      .strictObject({
        speed: nonnegative,
        dampen: ratio,
        drag: nonnegative,
        bySize: z.boolean(),
        bySpeed: z.boolean(),
      })
      .exactOptional(),
    noise: z
      .strictObject({
        strength: scalar,
        frequency: nonnegative,
        scroll: scalar,
        damping: z.boolean(),
      })
      .exactOptional(),
    sweep: sweep.exactOptional(),
  })
  .refine(m => !m.sweep || !(m.velocity || m.limit || m.noise), {
    path: ['sweep'],
    message: 'A sweep replaces velocity, limit and noise.',
  })
  .meta({
    dependentSchemas: { sweep: { properties: { velocity: false, limit: false, noise: false } } },
  })

const size = z.number().min(0).max(1e3)
const sizeCurve = curveIn(0, 1e3)
const sizeSpan = z.union([size, interval(size)])
const perAxis = <S extends z.ZodType>(v: S) => z.union([v, z.strictObject({ x: v, y: v, z: v })])
const trail = z.strictObject({
  kind: z.literal('trail'),
  lifetime: z.number().positive().max(120).describe('Lifetime of each point relative to particle lifetime.'),
  minVertexDistance: z.number().min(0).max(1e4),
  space,
  dieWithParticles: z.boolean(),
  sizeAffectsWidth: z.boolean(),
  inheritParticleColor: z.boolean(),
  width: sizeCurve,
})
const shape = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sprite') }),
  z.strictObject({ kind: z.literal('mesh'), mesh: id }),
  z.strictObject({
    kind: z.literal('stretched'),
    length: z.number().min(0.01).max(500),
    speed: z.number().min(0).max(100),
  }),
])

const tiles = z.int().min(1).max(64)
const atlas = z
  .strictObject({
    columns: tiles,
    rows: tiles,
    frame: z.union([z.literal('random'), z.int().min(0).max(4095)]),
  })
  .refine(v => v.frame === 'random' || v.frame < v.columns * v.rows, {
    path: ['frame'],
    message: 'Frame must be less than columns × rows.',
  })
const component = z.number().min(0).max(32)
const transform = triple(z.number().min(-1e4).max(1e4))
const axis = transform
  .refine(v => Math.hypot(...v) > 1e-8, 'Expected a nonzero hinge axis')
  .meta({ not: { const: [0, 0, 0] } })
const factor = z.number().min(-1e3).max(1e3)
const shared = {
  material: id,
  opacity: curveIn(0, 1).exactOptional(),
  size: perAxis(sizeCurve).exactOptional(),
  offset: transform.exactOptional(),
  rotation: transform.exactOptional(),
  pivot: transform.exactOptional(),
  hinge: z.strictObject({ axis, angle: curveIn(-1e4, 1e4) }).exactOptional(),
  scale: z.union([size, triple(size)]).exactOptional(),
  tint: triple(component).exactOptional(),
  gain: z
    .union([size, sizeCurve, z.strictObject({ attribute: id, base: factor, scale: factor })])
    .exactOptional(),
  visible: z.boolean().exactOptional(),
}

// Trail strips have no atlas and read the beam subset of the material language.
// Place dependentSchemas on each object so strict JSON Schema tools see its type.
const pivotRule = {
  dependentSchemas: {
    pivot: {
      anyOf: [
        { properties: { rotation: {} }, required: ['rotation'] },
        { properties: { hinge: {} }, required: ['hinge'] },
      ],
    },
  },
}
const order = z.enum(['ascending', 'descending']).exactOptional()
export const particleSortSchema = z
  .discriminatedUnion('by', [
    z.strictObject({ by: z.enum(['depth', 'distance']), order }),
    z.strictObject({ by: z.literal('attribute'), attribute: id, order }),
  ])
  .describe(
    'Stable order within a draw after budget admission. Defaults to descending. Attribute must name a float or uint on this emitter.',
  )
export type ParticleSort = z.infer<typeof particleSortSchema>

const meshNames = z
  .array(id)
  .min(2)
  .max(64)
  .refine(names => new Set(names).size === names.length, 'Expected distinct mesh outputs')
  .meta({ uniqueItems: true })
const dimension = z.float32().min(2 ** -126)
export const meshSelectionSchema = z
  .discriminatedUnion('by', [
    z.strictObject({
      by: z.literal('attribute'),
      outputs: meshNames,
      attribute: id.describe('Float or uint. Values are floored and clamped to the output index range.'),
    }),
    z.strictObject({
      by: z.literal('projectedSize'),
      outputs: meshNames,
      radius: dimension.describe('Common local radius scaled by particle size and emitter transform.'),
      thresholds: z
        .array(dimension)
        .min(1)
        .max(63)
        .describe(
          'Descending diameters as fractions of viewport height. A boundary belongs to the larger level.',
        ),
    }),
  ])
  .superRefine((v, ctx) => {
    if (v.by !== 'projectedSize') return
    if (v.thresholds.length !== v.outputs.length - 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['thresholds'],
        message: 'Expected one fewer threshold than outputs',
      })
    }
    for (let i = 1; i < v.thresholds.length; i++) {
      if (Math.fround(v.thresholds[i]) >= Math.fround(v.thresholds[i - 1])) {
        ctx.addIssue({
          code: 'custom',
          path: ['thresholds', i],
          message: 'Expected descending float32 thresholds',
        })
      }
    }
  })
  .describe(
    'Select one of the listed mesh outputs per resident GPU particle. Additional outputs still draw independently.',
  )
export type MeshSelection = z.infer<typeof meshSelectionSchema>

export const outputSchema = z
  .union([
    z
      .strictObject({
        ...shared,
        shape,
        sort: particleSortSchema.exactOptional(),
        atlas: atlas.exactOptional(),
        bindings: names(materialBindingSchema).exactOptional(),
      })
      .meta(pivotRule),
    z
      .strictObject({
        ...shared,
        shape: trail,
        bindings: names(beamBindingSchema).exactOptional(),
      })
      .meta(pivotRule),
  ])
  .refine(o => !o.pivot || !!(o.rotation || o.hinge), {
    path: ['pivot'],
    message: 'A pivot requires rotation or a hinge.',
  })

const life = z.number().min(0.0001).max(120)
const rgba = z.tuple([component, component, component, component])
const additionalName = id
  .refine(name => name !== 'main', 'The primary output reserves the name main.')
  .meta({ not: { const: 'main' } })
const additional: z.ZodRecord<typeof id, typeof outputSchema> = z
  .record(additionalName, outputSchema)
  .refine(items => Object.keys(items).length <= 63, 'Expected at most 63 additional outputs')
  .meta({ maxProperties: 63, description: 'The primary output reserves the name main.' })

const initialSettings = {
  importance: z.enum(['primary', 'detail']).exactOptional(),
  lifetime: z.union([life, interval(life)]),
  startSize: perAxis(sizeSpan),
  startColorSpace: z.enum(['linear', 'srgb']).exactOptional(),
  startColor: z.union([rgba, z.strictObject({ from: rgba, to: rgba })]),
  space,
}

// Keep references to the actual sub-schemas when TypeScript emits declarations.
type EmitterFields = typeof initialSettings & {
  motion: typeof motionSchema
  output: typeof outputSchema
  outputs: z.ZodExactOptional<typeof additional>
  meshSelection: z.ZodExactOptional<typeof meshSelectionSchema>
}
export const emitterSchema: z.ZodObject<EmitterFields, z.core.$strict> = z
  .strictObject({
    ...initialSettings,
    motion: motionSchema,
    output: outputSchema,
    outputs: additional.exactOptional(),
    meshSelection: meshSelectionSchema.exactOptional(),
  })
  .superRefine((v, ctx) => {
    v.meshSelection?.outputs.forEach((name, i) => {
      const output = name === 'main' ? v.output : v.outputs?.[name]
      if (output?.shape?.kind !== 'mesh') {
        ctx.addIssue({
          code: 'custom',
          path: ['meshSelection', 'outputs', i],
          message: 'Expected a named mesh output',
        })
      }
    })
  })

export type Motion = z.infer<typeof motionSchema>
export type Output = z.infer<typeof outputSchema>
export type EmitterProfile = z.infer<typeof emitterSchema>
