import { z } from 'zod'
import type { Parameter, Parameters, Values } from '@threert/materials/catalog'
import { catalog, INSTANCE_FORMAT, MaterialError, copyJSON } from '@threert/materials/authoring'

type Family = (typeof catalog)[number]
type InputShape<S extends Parameters> = {
  -readonly [K in keyof S]: z.ZodOptional<z.ZodType<Values<S>[K], Values<S>[K]>>
}

function field(p: Parameter) {
  if (p.type === 'enum') return z.enum(Object.keys(p.variants))
  if (p.type === 'color' || p.type === 'vec3') {
    const component = z.number().min(p.min).max(p.max)
    return z.tuple([component, component, component])
  }
  return (p.type === 'integer' ? z.int() : z.number()).min(p.min).max(p.max)
}

const stage = { fragment: 'fragment stage' } as const
const mode = { absolute: 'absolute value' } as const

function inputs<S extends Parameters>(spec: S) {
  const fields = Object.entries(spec).map(([name, p]) => [
    name,
    field(p)
      .optional()
      .meta({
        description:
          `${p.description.replace(/\.$/, '')} (${p.unit}). ` +
          (p.animatable ? `Animate the ${mode[p.mode]} in the ${stage[p.stage]}.` : 'Set only at creation.'),
        default: p.default,
      }),
  ])
  // Object.fromEntries erases the mapping from each literal key to its value.
  // Its type is recovered from the very same descriptors used in the loop.
  return z.strictObject(Object.fromEntries(fields) as InputShape<S>).superRefine((value, ctx) => {
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined)
        ctx.addIssue({ code: 'custom', path: [key], message: 'Omit fields that have no value.' })
    }
  })
}

function presetFor<D extends Family>(entry: D) {
  return z
    .strictObject({
      type: z.literal(entry.id as D['id']),
      inputs: inputs<D['parameters']>(entry.parameters),
    })
    .meta({ title: entry.label, description: entry.description })
}

// Source is inert, extensible JSON. It is never interpreted as a layer override.
const json = z.json()
const snapshot = z
  .strictObject({
    asset: z.string().regex(/\S/),
    parent: z.string().regex(/\S/).optional(),
    parameters: z.record(z.string(), json),
    textures: z.record(z.string(), json).optional(),
  })
  .catchall(json)

// Zod records deliberately omit "__proto__". Such keys in source snapshots
// are inert artist metadata. Escape them and the escape prefix on the way in,
// then rebuild own data properties without assigning to an object prototype.
function sourceKeys(value: unknown, encode: boolean): unknown {
  if (Array.isArray(value)) return value.map(item => sourceKeys(item, encode))
  if (!value || typeof value !== 'object') return value
  if (![null, Object.prototype].includes(Object.getPrototypeOf(value))) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const name = encode
        ? key === '__proto__' || key.startsWith('~')
          ? '~' + key
          : key
        : key.replace(/^~/, '')
      return [name, sourceKeys(item, encode)]
    }),
  )
}
const source = z
  .preprocess((value: z.input<typeof snapshot>, ctx) => {
    try {
      return sourceKeys(copyJSON(value), true)
    } catch (error) {
      if (!(error instanceof MaterialError)) throw error
      const path = error.path
        .split('/')
        .slice(1)
        .map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
      ctx.addIssue({ code: 'custom', path, message: error.hint })
      return z.NEVER
    }
  }, snapshot)
  .transform(value => sourceKeys(value, false) as z.infer<typeof snapshot>)

const layerId = z
  .string()
  .regex(/^(?!(?:base|default)$)\S(?:[\s\S]*\S)?$/)
  .describe(
    'Use a unique, nonempty layer name without leading or trailing whitespace. The names base and default are reserved.',
  )

function instanceFor<D extends Family>(entry: D) {
  const base = presetFor(entry)
  const layer = z.strictObject({ id: layerId, inputs: base.shape.inputs })
  const layers = z
    .array(layer)
    .superRefine((items, ctx) => {
      const seen = new Set<string>()
      for (const [index, { id }] of items.entries()) {
        if (seen.has(id))
          ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate layer name.' })
        seen.add(id)
      }
    })
    .meta({
      uniqueItems: true,
      description: 'List layers from parent to child. Each name must be unique within the instance.',
    })
  return z
    .strictObject({
      format: z.literal(INSTANCE_FORMAT),
      base,
      layers,
      source: source.optional(),
    })
    .meta({ title: entry.label + ' instance' })
}

// Keep tuple positions and literal family IDs after Array.map.
type Presets<T extends readonly Family[]> = { -readonly [I in keyof T]: ReturnType<typeof presetFor<T[I]>> }
type Instances<T extends readonly Family[]> = {
  -readonly [I in keyof T]: ReturnType<typeof instanceFor<T[I]>>
}
const presets = catalog.map(presetFor) as Presets<typeof catalog>
const instances = catalog.map(instanceFor) as Instances<typeof catalog>

export const materialPresetSchema = z.discriminatedUnion('type', presets).meta({
  title: 'ThreeRT materials',
  description:
    'A material preset with optional inputs. The catalog and the selected preset supply defaults for omitted parameters.',
})
export const materialInstanceSchema = z.union(instances).meta({
  title: 'ThreeRT material instances',
  description:
    'A base preset and ordered layers that override selected parameters within the same material family.',
})

export type MaterialPreset = z.infer<typeof materialPresetSchema>
export type MaterialInstance = z.infer<typeof materialInstanceSchema>
