import { z } from 'zod'

// Identifiers are dictionary keys in assets and code.
export const id = z
  .string()
  .regex(
    /^(?!(?:constructor|hasOwnProperty|isPrototypeOf|propertyIsEnumerable|toLocaleString|toString|valueOf)$)[A-Za-z][A-Za-z0-9_-]{0,47}$/,
  )
export const names = <S extends z.ZodType>(item: S) => z.record(id, item)
export const nonemptyNames = <S extends z.ZodType>(item: S) =>
  names(item)
    .refine(value => Object.keys(value).length > 0, 'Expected at least one entry')
    .meta({ minProperties: 1 })
export const scalarUnits = Object.freeze([
  'ratio',
  'm',
  'mm',
  'nm',
  '1/mm',
  'degrees',
  'radians',
  'exponent',
  'localUnits',
  's',
  'Hz',
  'worldUnits',
  'mmPerUnit',
  'cyclesPerUnit',
  'cellsPerUnit',
  'cyclesPerSecond',
  'radius',
  'screen-height',
  'none',
] as const)
export const scalarUnit = z.enum(scalarUnits)
export const slot = z.enum(['point3', 'direction3', 'color', ...scalarUnits])
export const vec3 = z.tuple([z.number(), z.number(), z.number()])
export const span = z.union([
  z.number(),
  z.tuple([z.number(), z.number()]).refine(([a, b]) => a <= b, 'Expected [min, max]'),
])
const time = z.number().min(0).max(1)
const slope = z.number().min(-10000).max(10000)
export function curveIn(min = -Infinity, max = Infinity) {
  let value = z.number()
  if (Number.isFinite(min)) value = value.min(min)
  if (Number.isFinite(max)) value = value.max(max)
  return z
    .union([
      z
        .array(z.tuple([time, value]))
        .min(1)
        .max(16),
      z
        .array(z.tuple([time, value, slope, slope]))
        .min(1)
        .max(16),
    ])
    .superRefine((keys, c) => {
      for (let i = 1; i < keys.length; i++)
        if (keys[i][0] - keys[i - 1][0] < 1e-6 - Number.EPSILON)
          c.addIssue({
            code: 'custom',
            message: 'Key times must increase by at least 0.000001',
            path: [i, 0],
          })
    })
    .describe('One to sixteen keys on [0,1]. Use linear pairs or Hermite keys with in/out slopes throughout.')
}
export const curve = curveIn()
const component = z.float32(),
  positive = z.float32().min(0)
const range = z.tuple([component, component])
const numeric = z.strictObject({ type: z.literal('float'), unit: scalarUnit, range, default: component })
const vector = z.strictObject({
  type: z.literal('vec3'),
  unit: scalarUnit,
  range,
  default: z.tuple([component, component, component]),
})
const rgb = z.strictObject({
  type: z.literal('color'),
  space: z.literal('linear-srgb'),
  default: z.tuple([positive, positive, positive]),
})
const definition = z.discriminatedUnion('type', [numeric, vector, rgb])
function checkRange(p: z.infer<typeof definition>, c: z.RefinementCtx) {
  if (p.type === 'color') return
  const [a, b] = p.range
  if (a > b) c.addIssue({ code: 'custom', message: 'Expected [min, max]', path: ['range'] })
  else if (typeof p.default === 'number') {
    if (p.default < a || p.default > b)
      c.addIssue({ code: 'custom', message: 'Default outside range', path: ['default'] })
  } else
    p.default.forEach((v, i) => {
      if (v < a || v > b)
        c.addIssue({ code: 'custom', message: 'Component outside range', path: ['default', i] })
    })
}
export const parameterDefinitionSchema = definition.superRefine(checkRange)
const local = { read: z.enum(['live', 'once']), global: id.exactOptional() }
export const parameter = z
  .discriminatedUnion('type', [numeric.extend(local), vector.extend(local), rgb.extend(local)])
  .superRefine(checkRange)
export type Parameter = z.infer<typeof parameter>
export type Curve = z.infer<typeof curve>
export type ScalarUnit = z.infer<typeof scalarUnit>
export type Slot = z.infer<typeof slot>
export type Vec3 = z.infer<typeof vec3>
