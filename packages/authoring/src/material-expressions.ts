import { z } from 'zod'
import { id, names, nonemptyNames, scalarUnit } from './core.ts'
import { type FunctionDescriptor, MaterialError } from '@threert/materials/catalog'
import {
  copyJSON,
  plain,
  pointer,
  readParameters,
  readTextureSlots,
  fragmentInputs,
  vertexInputs,
  compositionFunctions,
  compositionOperators,
  compositionChannels,
  compositionInputs,
  compositionLimits as limit,
} from '@threert/materials/authoring'

const f = z.float32(),
  color = z.float32().min(0).max(1)
export { f as expressionFloat, color as expressionRatio }
const vec2 = z.tuple([f, f]),
  vec3 = z.tuple([f, f, f]),
  vec4 = z.tuple([f, f, f, f])
const channel = z.enum(compositionChannels).exactOptional()
const nodeRef = z.strictObject({ node: id, channels: channel })
const argumentRef = z.union([nodeRef, z.strictObject({ arg: id, channels: channel })])

type Host = 'composition' | 'bsdf'
const hostInputs = { composition: compositionInputs, bsdf: fragmentInputs, vertex: vertexInputs }
type ReferenceHost = keyof typeof hostInputs

// A built-in has a known source width before material assets are linked.
// Terminal fields additionally have a fixed result width (scalar or RGB).
function builtins(host: ReferenceHost, width?: 1 | 3) {
  const inputs = hostInputs[host]
  if (!width) return [z.strictObject({ input: z.enum(Object.keys(inputs)), channels: channel })]
  const result: z.ZodType[] = []
  for (const type of new Set(Object.values(inputs))) {
    const input = z.enum(
      Object.entries(inputs)
        .filter(([, t]) => t === type)
        .map(([name]) => name),
    )
    if (type === 'float') {
      if (width === 1) result.push(z.strictObject({ input }))
      continue
    }
    const size = Number(type.slice(-1))
    const letters = 'xyzw'.slice(0, size) + 'rgba'.slice(0, size)
    const channels = z.enum(
      compositionChannels.filter(c => c.length === width && [...c].every(k => letters.includes(k))),
    )
    result.push(z.strictObject({ input, channels: size === width ? channels.exactOptional() : channels }))
  }
  return result
}

function materialReference(host: ReferenceHost, width?: 1 | 3): z.ZodType {
  const channels = width
    ? z.enum(compositionChannels.filter(c => c.length === width)).exactOptional()
    : channel
  return z.union([
    width ? z.strictObject({ node: id, channels }) : nodeRef,
    ...builtins(host, width),
    z.strictObject({ param: id, channels }),
    ...(host === 'bsdf' ? [] : [z.strictObject({ stream: id, channels })]),
    ...(host === 'composition' ? [z.strictObject({ varying: id, channels })] : []),
  ])
}

export const vertexValue = z.union([f, vec2, vec3, vec4, materialReference('vertex')])

const unit = z.string().min(1)
export const expressionParameter = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('float'), unit: scalarUnit, min: f, max: f, default: f }),
  z.strictObject({ type: z.literal('color'), default: z.tuple([color, color, color]) }),
  z.strictObject({ type: z.literal('vec3'), unit, min: f, max: f, default: vec3 }),
  z.strictObject({ type: z.literal('vec4'), unit, min: f, max: f, default: vec4 }),
])

function declarations<T extends z.ZodType>(item: T, maximum: number) {
  return names(item)
    .refine(table => Object.keys(table).length <= maximum, 'Too many declarations.')
    .meta({ maxProperties: maximum })
}

// Standalone files can validate lexical scope before the imported bodies
// arrive. Only the root material may read host resources and attributes.
function expressionSyntax(ref: z.ZodType, host: Host | 'lexical') {
  const scalar = z.union([f, ref]),
    uv = z.union([vec2, ref]),
    vector = z.union([vec3, ref])
  const value = z.union([f, vec2, vec3, vec4, ref])
  const argument = { float: scalar, vec2: uv, vec3: vector }
  // Publish named inputs, optional arguments and descriptions for each real
  // function. Keeping the schema data-driven avoids a second catalogue.
  function call([name, fn]: [string, FunctionDescriptor]) {
    const inputs = Object.fromEntries(fn.inputs.map(p => [p.name, argument[p.type].describe(p.description)]))
    const parameters = Object.fromEntries(
      Object.entries(fn.parameters).map(([key, p]) => {
        let spec: z.ZodType = argument[p.type]
        if (p.type === 'float' || p.integer || p.min !== undefined || p.max !== undefined) {
          let number: z.ZodNumber = p.integer ? z.int() : z.float32()
          if (p.min !== undefined) number = number.min(p.min)
          if (p.max !== undefined) number = number.max(p.max)
          const literal =
            p.type === 'float'
              ? number
              : p.type === 'vec2'
                ? z.tuple([number, number])
                : z.tuple([number, number, number])
          spec = z.union([literal, ref])
        }
        return [
          key,
          spec
            .exactOptional()
            .meta({ description: p.description, ...(p.default !== undefined && { default: p.default }) }),
        ]
      }),
    )
    return z
      .strictObject({
        fn: z.literal(name),
        inputs: z.strictObject(inputs),
        parameters: z.strictObject(parameters).exactOptional(),
      })
      .meta({ title: fn.label, description: fn.description })
  }
  const ops = compositionOperators
  const callRef = z.strictObject({ call: id, inputs: names(value) })
  const node = z.union([
    ...Object.entries(compositionFunctions).map(call),
    ...(host !== 'lexical'
      ? [
          z.strictObject({
            sample: id,
            uv,
            level: z
              .union([z.float32().min(0), ref])
              .exactOptional()
              .describe(
                'Explicit mip level, possibly fractional. Vertex sampling requires this value. Fragment sampling uses derivatives when the value is omitted.',
              ),
          }),
        ]
      : []),
    ...(host === 'composition'
      ? [
          z
            .strictObject({
              scene: z
                .enum(['color', 'depth'])
                .describe('Linear RGBA scene color or positive scene depth in meters.'),
              uv: uv
                .exactOptional()
                .describe(
                  'Screen UV with the origin at the top left. Omit to read the current fragment. An explicit depth UV requires a depth sampler.',
                ),
            })
            .describe('Read scene data in the fragment stage.'),
        ]
      : []),
    callRef,
    z.strictObject({ op: z.enum(ops.unary), a: value }),
    z.strictObject({ op: z.enum(ops.binary), a: value, b: value }),
    z.strictObject({ op: z.enum(ops.ternary), a: value, b: value, c: value }),
    ...ops.construct.map((op, i) =>
      z.strictObject({
        op: z.literal(op),
        components: z
          .array(value)
          .min(2)
          .max(i + 2),
      }),
    ),
  ])
  const nodes: z.ZodType = declarations(node, limit.nodes)
  const ratio = z.union([color, ref]),
    weight = ratio.exactOptional()
  return { nodes, value, uv, ratio, weight, vector, callRef, ref }
}

export function bsdfReference(width: 1 | 3) {
  return materialReference('bsdf', width)
}
export function materialGraph(host: Host) {
  return expressionSyntax(materialReference(host), host)
}

export const lexical = expressionSyntax(argumentRef, 'lexical')
const inputs = names(z.enum(['float', 'vec2', 'vec3', 'vec4']))
export const functionBody = { inputs, nodes: lexical.nodes }
const local = z
  .strictObject({ ...functionBody, output: lexical.value })
  .describe(
    'Local functions can read only their arguments, constants and internal nodes. Pass sampled values and host inputs explicitly.',
  )
export const localFunctions = declarations(local, limit.functions).exactOptional()
export function materialImports(kinds: readonly string[]) {
  return nonemptyNames(z.strictObject({ asset: id, kind: z.enum(kinds) }))
    .refine(table => Object.keys(table).length <= limit.imports, 'Too many imports.')
    .meta({ minProperties: 1, maxProperties: limit.imports })
    .exactOptional()
}

// A single document can refer to a file that is not available here. The
// library resolves imports as a unit. Validate self-contained files eagerly.
export function deferred(source: unknown, path = '') {
  // z.record drops __proto__. Reject it before an imported document can
  // silently lose an alias or node while waiting for its dependencies.
  if (source && typeof source === 'object')
    for (const [key, child] of Object.entries(source)) {
      const at = path + '/' + pointer(key)
      if (key === '__proto__')
        throw new MaterialError('INVALID_COMPOSITION', at, key, 'identifier', 'This field name is reserved.')
      deferred(child, at)
    }
  return source
}
export function parseDocument<T extends z.ZodType>(
  schema: T,
  prefix: number,
  prepare: (source: unknown) => unknown,
) {
  return z.preprocess((input: z.input<T>, ctx) => {
    try {
      return prepare(input)
    } catch (error) {
      if (!(error instanceof MaterialError)) throw error
      const path = error.path
        .split('/')
        .slice(1 + prefix)
        .map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
      ctx.addIssue({ code: 'custom', path, message: error.hint })
      return z.NEVER
    }
  }, schema)
}

export function parseMaterial<T extends z.ZodType>(
  schema: T,
  inspect: (input: unknown) => { source: unknown },
) {
  return parseDocument(schema, 0, input => {
    const source = copyJSON(input)
    if (!plain(source) || source.imports === undefined) return inspect(source).source
    // Ranges and texture identity do not depend on external symbols.
    readParameters(source.parameters)
    if (source.textures !== undefined) readTextureSlots(source.textures)
    return deferred(source)
  })
}
