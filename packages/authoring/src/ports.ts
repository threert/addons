import { z } from 'zod'
import { id, names, nonemptyNames, curveIn } from './core.ts'
import { drawInputs } from './data.ts'
import { streamIssues, domainIssues } from './stream-check.ts'

import { float32 as f, floatRange, portRange, conditional } from './constraints.ts'

const curve = curveIn(...floatRange)
const phase = z
  .strictObject({ particle: z.literal('phase') })
  .describe('Life fraction in [0,1] on particles. Distance fraction on a beam.')
const keys = z.strictObject({ curve, sample: z.enum(['current', 'stepStart']).exactOptional() })
const stripKeys = z.strictObject({ curve })
const vec4 = z.tuple([f, f, f, f])
const parameter = z.strictObject({ param: id })
// Play parameters bind a whole port or lane. Nested operands use the
// output grammar, where the simulation-step delta is unavailable.
const particle = drawInputs('particle')
const lane = z.union([parameter, particle.float])
const packed = z
  .strictObject({ components: z.tuple([lane, lane, lane, lane]) })
  .describe(
    'Four scalar expressions in xyzw order, evaluated per particle. Each lane can instead read one play parameter directly.',
  )
export const beamBindingSchema = z.union([f, z.tuple([f, f, f]), vec4, parameter, stripKeys, phase])
export const materialBindingSchema = z.union([
  phase,
  keys,
  vec4,
  packed,
  parameter,
  particle.float,
  particle.vec3,
])
export type MaterialBinding = z.infer<typeof materialBindingSchema>
export type BeamBinding = z.infer<typeof beamBindingSchema>

const nonempty = z.string().min(1)
function distinct<T extends z.ZodType>(item: T, min = 0) {
  const array = z.array(item)
  return (min ? array.min(min) : array)
    .refine(a => a.length === new Set(a).size, 'Entries must be distinct')
    .meta({ uniqueItems: true })
}
const uniqueStrings = distinct(nonempty)
const queue = z.int().min(0).max(5000)
const displacement = f.min(0).describe('Maximum additional displacement in world metres.')
// Keep the field-dependent widths in generated JSON Schema as well as Zod.
function when(key: string, match: object, field: string, constraint: object) {
  return conditional(
    { type: 'object', properties: { [key]: match } },
    { type: 'object', properties: { [field]: constraint } },
  )
}
export const portSchema = z
  .strictObject({
    type: z.enum(['float', 'color', 'vec3', 'vec4', 'integer', 'enum']),
    unit: nonempty,
    default: z.union([f, z.array(f).length(3), z.array(f).length(4), z.string()]),
    min: f.exactOptional(),
    max: f.exactOptional(),
    animatable: z.boolean(),
    mode: z.enum(['absolute', 'add', 'multiply']),
    stage: z.enum(['vertex', 'fragment', 'both']),
    description: z.string().exactOptional(),
    choices: uniqueStrings.exactOptional(),
  })
  .superRefine((p, c) => {
    const issue = (field: string, message: string) => c.addIssue({ code: 'custom', path: [field], message })
    const width = p.type === 'vec4' ? 4 : p.type === 'color' || p.type === 'vec3' ? 3 : 1
    if (p.animatable && (p.type === 'integer' || p.type === 'enum'))
      issue('type', 'Select variants at creation')
    const [min, max] = portRange(p)
    if (min > max) issue('max', 'Maximum below minimum')
    if (p.type === 'enum') {
      if (typeof p.default !== 'string' || !p.choices?.includes(p.default))
        issue('default', 'Expected a declared variant')
      return
    }
    if (p.type === 'color' && p.unit !== 'linear-srgb') issue('unit', 'Expected linear-srgb')
    if (Array.isArray(p.default) ? p.default.length !== width : width !== 1)
      issue('default', width === 1 ? 'Expected one scalar' : 'Expected ' + width + ' components')
    for (const v of Array.isArray(p.default) ? p.default : [p.default]) {
      if (typeof v !== 'number' || v < min || v > max || (p.type === 'integer' && !Number.isSafeInteger(v)))
        issue('default', 'Invalid value for the specified type or range')
    }
  })
  .meta({
    allOf: [
      when('type', { enum: ['vec3', 'color'] }, 'default', { type: 'array', minItems: 3, maxItems: 3 }),
      when('type', { const: 'vec4' }, 'default', { type: 'array', minItems: 4, maxItems: 4 }),
      when('type', { enum: ['float', 'integer'] }, 'default', { type: 'number' }),
      when('type', { const: 'enum' }, 'default', { type: 'string' }),
    ],
  })

export const materialDomains = Object.freeze(['surface', 'screen', 'distortion', 'decal'] as const)
export type MaterialDomain = (typeof materialDomains)[number]
export const materialOutputs = Object.freeze(['sprite', 'stretched', 'mesh', 'trail', 'ribbon'] as const)
export const materialSemantics = Object.freeze([
  'spriteUV',
  'meshUV',
  'stripUV',
  'screenUV',
  'worldPosition',
  'worldNormal',
  'viewDirection',
  'eyeDepth',
  'tint',
] as const)
export const blendFactors = Object.freeze([
  'zero',
  'one',
  'src',
  'one-minus-src',
  'src-alpha',
  'one-minus-src-alpha',
  'dst',
  'one-minus-dst',
  'dst-alpha',
  'one-minus-dst-alpha',
] as const)
const weighted = ['add', 'subtract', 'reverse-subtract'] as const
const extrema = ['min', 'max'] as const
export const blendOperations = Object.freeze([...weighted, ...extrema] as const)
export const depthComparisons = Object.freeze([
  'never',
  'less',
  'equal',
  'less-equal',
  'greater',
  'not-equal',
  'greater-equal',
  'always',
] as const)
export type MaterialOutput = (typeof materialOutputs)[number]
export type MaterialSemantic = (typeof materialSemantics)[number]
export type BlendFactor = (typeof blendFactors)[number]
export type BlendOperation = (typeof blendOperations)[number]
export type DepthCompare = (typeof depthComparisons)[number]

const factor = z.enum(blendFactors).meta({ title: 'BlendFactor' })
export const blendComponentSchema = z
  .union([
    z.strictObject({ operation: z.enum(weighted), srcFactor: factor, dstFactor: factor }),
    z.strictObject({ operation: z.enum(extrema), srcFactor: z.literal('one'), dstFactor: z.literal('one') }),
  ])
  .meta({ title: 'BlendComponent' })
export const materialRenderStateSchema = z
  .strictObject({
    colorSpace: z.literal('linear-srgb'),
    blend: z.union([
      z.literal('opaque'),
      z.strictObject({ color: blendComponentSchema, alpha: blendComponentSchema }),
    ]),
    coverage: z.enum(['solid', 'cutout', 'alpha', 'alpha-to-coverage']),
    coveragePresets: z.array(nonempty).exactOptional(),
    side: z.enum(['front', 'back', 'double']),
    depthTest: z.union([z.literal(false), z.enum(depthComparisons).meta({ title: 'DepthCompare' })]),
    depthWrite: z.boolean(),
    colorWrite: z.boolean(),
    depthBias: z.strictObject({ factor: f, units: z.int32() }).exactOptional(),
    queue,
    displacement,
    localTime: z.boolean(),
    resources: z.array(
      z.strictObject({
        id: nonempty,
        kind: z.enum(['texture', 'opaque-backdrop']),
        owner: z.enum(['library', 'renderer']),
        description: z.string(),
      }),
    ),
  })
  .meta({ title: 'MaterialRenderState' })
// Instance overrides can only affect the fixed-function pipeline and queue.
// Shader coverage, resource ownership and displacement stay with the program.
const state = materialRenderStateSchema.shape
export const materialRenderOptionsSchema = z
  .strictObject({
    blend: state.blend.exactOptional(),
    side: state.side.exactOptional(),
    depthTest: state.depthTest.exactOptional(),
    depthWrite: state.depthWrite.exactOptional(),
    colorWrite: state.colorWrite.exactOptional(),
    depthBias: state.depthBias,
    queue: state.queue.exactOptional(),
  })
  .meta({ title: 'MaterialRenderOptions' })
const parameterMap = names(portSchema)
// Texture references name host-owned resources. They do not consume any
// per-instance lanes, and can never be supplied via a particle expression.
export const materialTextureSlotSchema = z
  .strictObject({
    type: z.literal('texture2d'),
    colorSpace: z.enum(['srgb', 'linear-srgb', 'none']),
    resource: id,
    stage: z.enum(['vertex', 'fragment', 'both']),
  })
  .meta({ title: 'MaterialTextureSlot' })
const textureMap = nonemptyNames(materialTextureSlotSchema)
const streamShape = z
  .strictObject({
    attribute: id.describe('Raw mesh attribute. Use color, tangent, uv, uv1 through uv7 or a custom name.'),
    type: z.enum(['float', 'vec2', 'vec3', 'vec4']),
    stage: z.enum(['vertex', 'fragment', 'both']),
  })
  .meta({
    title: 'MaterialStream',
    allOf: [
      when('attribute', { enum: ['position', 'normal'] }, 'type', { const: 'vec3' }),
      when('attribute', { enum: ['color', 'tangent'] }, 'type', { const: 'vec4' }),
      when('attribute', { type: 'string', pattern: '^uv[1-7]?$' }, 'type', {
        enum: ['vec2', 'vec3', 'vec4'],
      }),
      {
        type: 'object',
        properties: {
          attribute: {
            not: {
              type: 'string',
              pattern:
                '^(?:fx(?:Center|Velocity|Rotation|Size|Tint|Config|Scale|RawUV|Material[0-9]+|Vertex[0-9]+)|uv(?:0|[89]|[0-9]{2,}))$',
            },
          },
        },
      },
    ],
  })
// Programs validate the full list together, including duplicate attribute
// names. A standalone stream uses the same rules at its own field paths.
export const materialStreamSchema = streamShape.superRefine((s, c) => {
  for (const { field, message } of streamIssues([s])) c.addIssue({ code: 'custom', path: [field], message })
})
// Zod omits "__proto__" when parsing a record. Reject it before a program
// could silently lose a static input that the runtime would reject.
function dictionary<S extends typeof parameterMap | typeof textureMap>(schema: S) {
  return z.preprocess((input: z.input<S>, c) => {
    if (input && typeof input === 'object') {
      const proto = Object.getPrototypeOf(input)
      if (proto !== Object.prototype && proto !== null)
        c.addIssue({ code: 'custom', message: 'Expected a plain dictionary' })
      if (Object.hasOwn(input, '__proto__'))
        c.addIssue({ code: 'custom', path: ['__proto__'], message: 'Expected an identifier' })
    }
    return input
  }, schema)
}
// Preserve domain restrictions for JSON-only editors. Without a domain a
// material remains eligible for ordinary geometry hosts.
const projection = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
})
const domainRule = (values: MaterialDomain[], properties: Record<string, unknown>) =>
  conditional(projection({ domain: { enum: values } }, ['domain']), projection(properties))
const semantic = (...values: MaterialSemantic[]) => ({ type: 'array', contains: { enum: values } })
const domainRules = [
  domainRule(['distortion', 'decal', 'screen'], {
    requirements: projection({ lighting: { const: 'unlit' }, semantics: semantic('screenUV') }, ['lighting']),
    render: projection({ depthWrite: { const: false }, colorWrite: { const: true } }),
  }),
  domainRule(['distortion'], {
    requirements: projection(
      { sceneDepth: { const: true }, sceneColor: { const: true }, semantics: semantic('eyeDepth') },
      ['sceneDepth', 'sceneColor'],
    ),
  }),
  domainRule(['decal', 'screen'], {
    requirements: projection({
      outputs: { const: ['mesh'] },
      attributes: { const: ['position'] },
      streams: false,
      customVaryings: false,
    }),
    render: projection({ displacement: { const: 0 } }),
    parameters: { type: 'object', additionalProperties: projection({ stage: { const: 'fragment' } }) },
    textures: { type: 'object', additionalProperties: projection({ stage: { const: 'fragment' } }) },
  }),
  domainRule(['decal'], { requirements: projection({ sceneDepth: { const: true } }, ['sceneDepth']) }),
  domainRule(['screen'], {
    render: projection({ side: { not: { const: 'back' } }, depthTest: { const: 'always' } }),
    requirements: conditional(
      projection({ semantics: semantic('eyeDepth', 'worldNormal', 'worldPosition') }),
      projection({ sceneDepth: { const: true } }, ['sceneDepth']),
    ),
  }),
]
export const materialProgramSchema = z
  .strictObject({
    id,
    family: nonempty,
    variant: nonempty.describe('Compile-time features of this shader program.'),
    domain: z.enum(materialDomains).meta({ title: 'MaterialDomain' }).exactOptional(),
    dependencies: distinct(id, 1)
      .describe('Sorted, unique IDs of transitively referenced material assets.')
      .exactOptional(),
    parameters: dictionary(parameterMap),
    textures: dictionary(textureMap).exactOptional(),
    ports: uniqueStrings.describe('Exactly the animatable parameter names.'),
    requirements: z.strictObject({
      outputs: distinct(z.enum(materialOutputs).meta({ title: 'MaterialOutput' }), 1),
      semantics: distinct(z.enum(materialSemantics).meta({ title: 'MaterialSemantic' })),
      attributes: uniqueStrings,
      streams: z.array(streamShape).min(1).meta({ uniqueItems: true }).exactOptional(),
      sampling: z
        .strictObject({
          vertex: z.int().nonnegative(),
          fragment: z.int().nonnegative(),
          sceneColor: z.int().nonnegative(),
          sceneDepth: z.int().nonnegative(),
        })
        .describe(
          'Explicit reads per invocation. Vertex and fragment count material textures only. Scene reads are additional fragment operations.',
        )
        .exactOptional(),
      customVaryings: z
        .int()
        .positive()
        .describe('Additional locations written by the vertex program.')
        .exactOptional(),
      sceneColor: z.boolean().exactOptional(),
      sceneDepth: z.boolean().exactOptional(),
      usesFragmentDerivatives: z.boolean().exactOptional(),
      lighting: z.enum(['lit', 'unlit', 'transmission']).exactOptional(),
    }),
    render: materialRenderStateSchema,
  })
  .superRefine((s, c) => {
    if (s.dependencies)
      for (let i = 1; i < s.dependencies.length; i++)
        if (s.dependencies[i - 1] > s.dependencies[i])
          c.addIssue({
            code: 'custom',
            path: ['dependencies', i],
            message: 'Expected ascending material asset ids',
          })
    for (const { path, message } of domainIssues(s)) c.addIssue({ code: 'custom', path, message })
    const resources = new Map<string, string>()
    for (const [name, slot] of Object.entries(s.textures ?? {})) {
      if (Object.hasOwn(s.parameters, name))
        c.addIssue({
          code: 'custom',
          path: ['textures', name],
          message: 'Texture and parameter names must differ',
        })
      if (resources.has(slot.resource) && resources.get(slot.resource) !== slot.colorSpace)
        c.addIssue({
          code: 'custom',
          path: ['textures', name, 'colorSpace'],
          message: 'Conflicting color spaces for ' + slot.resource,
        })
      resources.set(slot.resource, slot.colorSpace)
    }
    for (const { index, field, message } of streamIssues(s.requirements.streams))
      c.addIssue({ code: 'custom', path: ['requirements', 'streams', index, field], message })
    const dynamic = new Set(s.ports)
    for (const [k, p] of Object.entries(s.parameters))
      if (dynamic.delete(k) !== p.animatable)
        c.addIssue({
          code: 'custom',
          path: ['parameters', k, 'animatable'],
          message: 'Dynamic ports must match animatable inputs',
        })
    if (dynamic.size)
      c.addIssue({ code: 'custom', path: ['ports'], message: 'Undeclared port ' + [...dynamic][0] })
  })
  .meta({ allOf: domainRules })
// Accept the same immutable program descriptions as the generated consumers.
type Descriptor<T> = T extends object ? { readonly [K in keyof T]: Descriptor<T[K]> } : T
export type BlendComponent = Descriptor<z.infer<typeof blendComponentSchema>>
export type MaterialRenderState = Descriptor<z.infer<typeof materialRenderStateSchema>>
export type MaterialRenderOptions = Descriptor<z.infer<typeof materialRenderOptionsSchema>>
export type MaterialPort = Descriptor<z.infer<typeof portSchema>>
export type MaterialStream = Descriptor<z.infer<typeof streamShape>>
export type MaterialTextureSlot = Descriptor<z.infer<typeof materialTextureSlotSchema>>
export type MaterialProgramSpec = Descriptor<z.infer<typeof materialProgramSchema>>
export { blendStates, materialRenderState } from './render.ts'
