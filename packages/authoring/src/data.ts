import type { DataCondition, DataRead, DataType } from './expression-types.ts'
export type * from './expression-types.ts'
import { z } from 'zod'
import { id, names, nonemptyNames } from './core.ts'

const scalar = z.float32()
const vec3 = z.tuple([scalar, scalar, scalar])
const name = z.string().regex(/^\S(?:[\s\S]*\S)?$/)
const dataType = z.enum(['float', 'vec3', 'uint'])

// Recursive edges have explicit types so TypeScript can emit compact declarations.
// The operation lists supply both the accepted keys and the inferred key unions.
const message = { channel: id, column: id, source: name.exactOptional() }
const scalarInputs = z.enum(['index', 'age', 'lifetime', 'delta', 'time', 'gain'])
type Scope = 'any' | 'particle' | 'pool'
function leaves(mode: Scope) {
  // At draw time a direct parameter is a play uniform, not an operand in
  // particle arithmetic. The GPU pool has no external row or message source.
  const inputs = mode === 'any' ? scalarInputs : scalarInputs.exclude(['delta'])
  const scalarLeaf = z.union([
    scalar,
    z.strictObject({ particle: inputs }),
    ...(mode === 'pool' ? [] : [z.strictObject({ ...message, fallback: scalar })]),
  ])
  const pointLeaf = z.union([
    vec3,
    z.strictObject({ particle: z.enum(['position', 'velocity', 'normal', 'tint']) }),
    z.strictObject({ attribute: id }),
    ...(mode === 'any' ? [z.strictObject({ param: id })] : []),
    ...(mode === 'pool'
      ? []
      : [
          z.strictObject({
            table: id,
            column: id,
            row: z.union([z.int().nonnegative(), z.enum(['particle', 'batch'])]).exactOptional(),
          }),
          z.strictObject({ ...message, fallback: vec3 }),
        ]),
  ])
  return { scalarLeaf, pointLeaf }
}
type Leaves = ReturnType<typeof leaves>
const comparisons = ['lt', 'lte', 'gt', 'gte', 'eq', 'ne'] as const
const binary = ['add', 'sub', 'mul', 'div', 'min', 'max'] as const
const ternary = ['clamp', 'mix', 'smoothstep', 'vec3'] as const
type Operation<K extends string, V> = { [P in K]: { [Op in P]: V } }[K]
type Pair = [ReadTree, ReadTree]
type PredicateTree =
  | Operation<(typeof comparisons)[number], Pair>
  | Operation<'and' | 'or', [PredicateTree, PredicateTree]>
  | { not: PredicateTree }
type PointRead =
  | z.infer<Leaves['pointLeaf']>
  | { field: string; at?: PointRead }
  | { if: [PredicateTree, ReadTree, ReadTree] }
  | Operation<(typeof binary)[number], Pair>
  | Operation<(typeof ternary)[number], [ReadTree, ReadTree, ReadTree]>
  | { normalize: PointRead }
type ReadTree =
  | PointRead
  | z.infer<Leaves['scalarLeaf']>
  | { dot: [PointRead, PointRead] }
  | { length: PointRead }
  | { component: [PointRead, 0 | 1 | 2] }

type Schema<T> = z.ZodType<T, T>
type Branches<K extends readonly string[], T extends z.ZodType> = {
  [P in keyof K]: z.ZodObject<Record<K[P], T>, z.core.$strict>
}
function operators<const K extends readonly string[], T extends z.ZodType>(keys: K, input: T) {
  // Array.map loses tuple positions. Restore one literal key per strict object.
  const branches = keys.map(key => z.strictObject({ [key]: input })) as Branches<K, T>
  return z.union(branches)
}
function grammar(scope: Scope) {
  const { pointLeaf, scalarLeaf } = leaves(scope)
  const read: Schema<ReadTree> = z.lazy(() => readTree)
  const condition: Schema<PredicateTree> = z.lazy(() => conditionTree)
  const pair = z.tuple([read, read])
  const conditionTree: Schema<PredicateTree> = z.union([
    operators(comparisons, pair),
    operators(['and', 'or'], z.tuple([condition, condition])),
    z.strictObject({ not: condition }),
  ])

  // Exclude known scalar-only forms at a sample point. The compiler checks the
  // types of named inputs and arithmetic expressions after module binding.
  const vector: Schema<PointRead> = z.lazy(() => point)
  const point: Schema<PointRead> = z.union([
    pointLeaf,
    z.strictObject({ field: name, at: vector.exactOptional() }),
    z.strictObject({ if: z.tuple([condition, read, read]) }),
    operators(binary, pair),
    operators(ternary, z.tuple([read, read, read])),
    z.strictObject({ normalize: vector }),
  ])
  const readTree: Schema<ReadTree> = z.union([
    scalarLeaf,
    point,
    z.strictObject({ dot: z.tuple([vector, vector]) }),
    z.strictObject({ length: vector }),
    z.strictObject({ component: z.tuple([vector, z.literal([0, 1, 2])]) }),
  ])
  return { readTree, conditionTree }
}

// Check before descending into recursive Zod unions. JSON Schema can express
// the shape but cannot count all nodes across recursive references. The runtime
// compiler checks these bounds again after substituting module arguments.
const tuples = new Set([...comparisons, ...binary, ...ternary, 'if', 'and', 'or', 'dot'])
function bounded<T>(tree: Schema<T>): Schema<T> {
  return z
    .preprocess((input: T, ctx) => {
      let remaining = 4096
      function within(node: unknown, depth: number): boolean {
        if (depth > 64 || --remaining < 0) return false
        if (!node || typeof node !== 'object' || Array.isArray(node)) return true
        for (const [op, args] of Object.entries(node)) {
          if (op === 'at' || op === 'normalize' || op === 'length' || op === 'not') {
            if (!within(args, depth + 1)) return false
          } else if (Array.isArray(args)) {
            if (op === 'component' && !within(args[0], depth + 1)) return false
            if (tuples.has(op)) for (const arg of args) if (!within(arg, depth + 1)) return false
          }
        }
        return true
      }
      if (within(input, 1)) return input
      ctx.addIssue({ code: 'custom', message: 'Expression exceeds 64 levels or 4096 nodes' })
      return z.NEVER
    }, tree)
    .describe('At most 64 expression levels and 4096 nodes after module expansion.')
}
// A named attribute or table column has no type until the module is linked.
// Carry a set of possible result types up the tree in one pass. This avoids
// trying all scalar/vector overloads recursively on deeply nested expressions.
const F = 1,
  V = 2,
  U = 4,
  any = F | V | U
function numeric(value: number) {
  return F | (Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff ? U : 0)
}
function predicateOK(value: PredicateTree): boolean {
  if ('not' in value) return predicateOK(value.not)
  if ('and' in value) return value.and.every(predicateOK)
  if ('or' in value) return value.or.every(predicateOK)
  const pair: Pair = Object.values(value)[0]
  return pair.every(arg => (possible(arg) & F) !== 0)
}
function possible(value: ReadTree): number {
  if (typeof value === 'number') return numeric(value)
  if (Array.isArray(value)) return V
  if ('particle' in value) {
    if (value.particle === 'index') return U | F
    return ['position', 'normal', 'velocity', 'tint'].includes(value.particle) ? V : F
  }
  if ('channel' in value) return typeof value.fallback === 'number' ? numeric(value.fallback) : V
  if ('attribute' in value || 'table' in value || 'param' in value) return any
  if ('field' in value) return value.at === undefined || possible(value.at) & V ? V | F : 0
  if ('if' in value) {
    const [test, yes, no] = value.if
    return predicateOK(test) ? possible(yes) & possible(no) : 0
  }
  if ('normalize' in value) return possible(value.normalize) & V
  if ('length' in value) return possible(value.length) & V ? F : 0
  if ('component' in value) return possible(value.component[0]) & V ? F : 0
  if ('dot' in value) return possible(value.dot[0]) & possible(value.dot[1]) & V ? F : 0
  const [op, operands] = Object.entries(value)[0] as [string, ReadTree[]]
  const [a, b, c] = operands.map(possible)
  if (!a || !b || c === 0) return 0
  switch (op) {
    case 'add':
    case 'min':
    case 'max':
      return a & b
    case 'sub':
      return a & b & (F | V)
    case 'mul':
    case 'div':
      return (a & b & (op === 'mul' ? F | U : F)) | ((a | b) & V)
    case 'vec3':
      return a & b & c & F ? V : 0
    case 'mix':
      return (a & b & c & F) | (a & b & V)
    case 'clamp':
      return (a & b & c) | (b & c & F ? a & V : 0)
    case 'smoothstep':
      return (a & b & c & F) | (a & b & (F | V) ? c & V : 0)
    default:
      return 0
  }
}
const { readTree, conditionTree } = grammar('any')
const general = bounded(readTree)
// Keep a named schema across recursive expression references in emitted declarations.
export interface ReadSchema<T extends DataType> extends z.ZodType<DataRead<T>, DataRead<T>> {}
function resultType<T extends DataType>(mask: number, name: string, syntax = general): ReadSchema<T> {
  function accepts(node: ReadTree): node is ReadTree & DataRead<T> {
    return !!(possible(node) & mask)
  }
  return z
    .preprocess(
      (node: DataRead<T>) => node,
      syntax.transform((node, ctx): DataRead<T> => {
        if (accepts(node)) return node
        ctx.addIssue({ code: 'custom', message: 'Expression cannot produce ' + name })
        return z.NEVER
      }),
    )
    .nonoptional()
}
export const dataConditionSchema: Schema<DataCondition> = z
  .preprocess(
    (node: DataCondition) => node,
    bounded(conditionTree).refine(
      (node): node is PredicateTree & DataCondition => predicateOK(node),
      'Comparisons require scalars',
    ),
  )
  .nonoptional()
export const dataReadSchema: ReadSchema<DataType> = resultType<DataType>(any, 'a numeric value')
const floatRead = resultType<'float'>(F, 'a float')
const vectorRead = resultType<'vec3'>(V, 'a vector')
const uintRead = resultType<'uint'>(U, 'an unsigned integer')

/** Recursive draw-only grammar for port-specific editor hints. */
export function drawInputs(mode: 'particle' | 'pool'): {
  float: ReadSchema<'float'>
  vec3: ReadSchema<'vec3'>
} {
  const syntax = bounded(grammar(mode).readTree)
  return {
    float: resultType<'float'>(F, 'a float', syntax),
    vec3: resultType<'vec3'>(V, 'a vector', syntax),
  }
}

const columns = nonemptyNames(dataType)
const channel = z.strictObject({
  fields: columns,
  capacity: z.int().positive(),
  lifetime: scalar.min(0.5e-6).max(Number.MAX_SAFE_INTEGER / 1e6),
  overflow: z.enum(['error', 'drop-newest', 'drop-oldest']),
})
const attribute = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('float'), init: floatRead, update: floatRead.exactOptional() }),
  z.strictObject({ type: z.literal('vec3'), init: vectorRead, update: vectorRead.exactOptional() }),
  z.strictObject({ type: z.literal('uint'), init: uintRead, update: uintRead.exactOptional() }),
])

// A bare type requires an argument. A declared default makes it optional.
const moduleParameter = z.union([
  dataType,
  z.strictObject({ type: z.literal('float'), default: scalar }),
  z.strictObject({ type: z.literal('vec3'), default: vec3 }),
  z.strictObject({ type: z.literal('uint'), default: z.uint32() }),
])
const attributeModule = z.strictObject({
  parameters: names(moduleParameter).exactOptional(),
  attributes: nonemptyNames(attribute),
})
const moduleUse = z.strictObject({
  module: id,
  args: names(dataReadSchema).exactOptional(),
  prefix: id.exactOptional(),
  map: names(id).exactOptional(),
})
const outputs = z.strictObject({
  gain: floatRead.exactOptional(),
  size: floatRead.exactOptional(),
  tint: vectorRead.exactOptional(),
  offset: vectorRead.exactOptional(),
})
const publish = z.strictObject({
  on: z.enum(['birth', 'contact', 'death']).exactOptional(),
  channel: id,
  data: nonemptyNames(dataReadSchema),
})
const emitter = z.strictObject({
  use: z.array(moduleUse).exactOptional(),
  attributes: names(attribute).exactOptional(),
  updateMode: z.enum(['frame', 'fixed']).exactOptional(),
  outputs: outputs.exactOptional(),
  publish: publish.exactOptional(),
})

export const dataSchema = z.strictObject({
  modules: names(attributeModule).exactOptional(),
  fields: z.record(name, z.enum(['float', 'vec3'])).exactOptional(),
  tables: names(columns).exactOptional(),
  channels: names(channel).exactOptional(),
  emitters: names(emitter).exactOptional(),
})

export type DataDefinition = z.infer<typeof dataSchema>
