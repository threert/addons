import { check, child, EffectError, fail } from '../error.ts'
import { freeze, id, record, snapshot } from '../source.ts'
import type { Value } from '../types.ts'
import {
  channelDefinition,
  dict,
  name,
  point,
  scalar,
  shape,
  typed,
  typeOf,
  validateValue,
  vec,
} from './values.ts'
import type {
  Channel,
  DataAccess,
  DataPhase,
  DataRead,
  DataReadScope,
  DataShape,
  DataType,
  DataValue,
  FieldType,
  NumericIR,
  ParticleInput,
} from './types.ts'
import type { Context, DataPlan, Reader } from './plan.ts'
import type { ModuleInstance } from './modules.ts'
import { checkedNode, expect, operator, type Budget, type Read } from './operators.ts'

export interface Scope extends Pick<DataPlan, 'channels' | 'tables' | 'fields'> {
  attributes: Record<string, DataType>
  accesses: DataAccess[]
  external?: boolean
}
export function readSource(source: unknown, scope: DataReadScope, path: string) {
  try {
    return snapshot({ source, scope })
  } catch (e) {
    if (e instanceof EffectError && e.pointer.startsWith('/source'))
      fail(path + e.pointer.slice('/source'.length), e.expected)
    throw e
  }
}
export function readScope(raw: unknown): Scope {
  const path = '/scope'
  record(raw, path, ['attributes', 'fields', 'channels', 'tables', 'modules'])
  const attributes = dict<DataType>(),
    fields = dict<FieldType>(),
    tables = dict<DataShape>(),
    channels = dict<Channel>()
  for (const kind of ['attributes', 'fields', 'tables', 'channels'] as const) {
    if (!(kind in raw)) continue
    const registry = raw[kind],
      base = child(path, kind)
    record(registry, base)
    for (const [key, value] of Object.entries(registry)) {
      const p = child(base, key)
      if (kind === 'fields') {
        name(key, p)
        check(value === 'float' || value === 'vec3', p, 'expected float or vec3')
        fields[key] = value
      } else {
        id(key, p)
        if (kind === 'attributes') {
          typeOf(value, p)
          attributes[key] = value
        }
        if (kind === 'tables') {
          shape(value, p)
          tables[key] = value
        }
        if (kind === 'channels') channels[key] = channelDefinition(value, p)
      }
    }
  }
  return { accesses: [], attributes, channels, fields, tables, external: true }
}
/** A stand-alone checked expression with no retained frame, rows or play instance. */
export function compileDataRead<T extends DataType>(
  source: DataRead<NoInfer<T>>,
  type: T,
  scope: DataReadScope = {},
  phase: DataPhase = 'output',
  path = '/read',
) {
  const raw = readSource(source, scope, path)
  typeOf(type, path)
  check(
    phase === 'init' || phase === 'update' || phase === 'publish' || phase === 'output',
    path,
    'invalid data phase',
  )
  const context = readScope(raw.scope)
  const read = link(context, phase, raw.source, type, path)
  return Object.freeze({
    type,
    ir: read.ir,
    accesses: Object.freeze(context.accesses.map(a => Object.freeze(a))),
    evaluate: (state: Context) => typed(read(state), type, path) as DataValue<T>,
  })
}
type PhaseScope = Scope & { phase: DataPhase; instance?: ModuleInstance; budget: Budget }
const builtins: Record<ParticleInput, DataType> = {
  index: 'uint',
  age: 'float',
  lifetime: 'float',
  delta: 'float',
  time: 'float',
  position: 'vec3',
  velocity: 'vec3',
  normal: 'vec3',
  tint: 'vec3',
  gain: 'float',
}
const zero = vec(0, 0, 0)
const particle: Record<ParticleInput, (s: Context) => Value> = {
  index: s => s.index,
  age: s => s.pose?.age ?? (Math.round(s.time * 1e6) - Math.round(s.burst.start * 1e6)) / 1e6,
  lifetime: s => s.pose?.life ?? s.burst.lifetime,
  velocity: s => s.pose?.velocity ?? zero,
  normal: s => s.pose?.normal ?? zero,
  delta: s => s.delta,
  time: s => s.time,
  position: s => s.position,
  tint: s => s.burst.tint,
  gain: s => s.burst.gain,
}

// Resolve and type check paths once. The closures capture immutable names and constants,
// never a live source row, particle, field snapshot or play instance.
function resolve(source: unknown, path: string, scope: PhaseScope): Read {
  return checkedNode(scope.budget, path, () => resolveNode(source, path, scope))
}
function resolveNode(source: unknown, path: string, scope: PhaseScope): Read {
  const { phase, accesses } = scope
  // A player already validates its inputs at the data boundary. Standalone
  // clients supply a context directly, so validate each selected leaf too.
  function input(ir: NumericIR, get: Read['read']): Read {
    const { type } = ir
    if (!scope.external) return { type, ir, read: get }
    return {
      type,
      ir,
      read: s => {
        const value = get(s)
        validateValue(value, type, path)
        return value
      },
    }
  }
  const access = (
    kind: DataAccess['kind'],
    key: string,
    type: DataType,
    lifetime: DataAccess['lifetime'],
    column?: string,
    row?: DataAccess['row'],
    explicitPosition = false,
    sender?: string,
  ) => {
    accesses.push({
      pointer: child(path, kind),
      phase,
      kind,
      name: key,
      type,
      lifetime,
      mode: 'read',
      ...(column === undefined ? {} : { column }),
      ...(row === undefined ? {} : { row }),
      ...(sender && { source: sender }),
      ...(explicitPosition && { explicitPosition: true }),
    })
  }
  if (typeof source === 'number') {
    scalar(source, path)
    const type = Number.isInteger(source) && source >= 0 && source <= 0xffffffff ? 'uint' : 'float'
    return { type, ir: { op: 'literal', type, value: source }, read: () => source }
  }
  if (Array.isArray(source)) {
    const v = point(source, path)
    return { type: 'vec3', ir: { op: 'literal', type: 'vec3', value: v }, read: () => v }
  }
  record(source, path)
  const expression = operator(source, path, (value, p) => resolve(value, p, scope), scope.budget)
  if (expression) return expression
  if ('param' in source) {
    record(source, path, ['param'])
    const p = path + '/param'
    id(source.param, p)
    const arg = scope.instance?.args[source.param]
    check(
      arg,
      p,
      scope.phase === 'output' && !scope.instance
        ? 'play parameters must bind a whole input or an individual vec4 lane'
        : 'unknown module parameter',
    )
    arg.used = true
    const input = resolve(arg.value, arg.path, { ...scope, instance: undefined })
    return expect(input, arg.type, arg.path)
  }
  if ('particle' in source) {
    record(source, path, ['particle'])
    const key = source.particle
    check(
      typeof key === 'string' && Object.hasOwn(builtins, key),
      path + '/particle',
      'unknown particle input',
    )
    check(key !== 'delta' || phase === 'update', path + '/particle', 'delta is available only during update')
    const type = builtins[key as ParticleInput]
    access('particle', key, type, 'particle')
    return input({ op: 'particle', type, name: key as ParticleInput }, particle[key as ParticleInput])
  }
  if ('attribute' in source) {
    record(source, path, ['attribute'])
    id(source.attribute, path + '/attribute')
    const key = scope.instance?.names[source.attribute] ?? source.attribute
    const type = scope.attributes[key]
    check(type, path + '/attribute', 'unknown particle attribute')
    access('attribute', key, type, 'particle')
    return input({ op: 'attribute', type, name: key }, s => s.attributes[key])
  }
  if ('field' in source) {
    record(source, path, ['field', 'at'])
    const key = source.field
    name(key, path + '/field')
    const type = scope.fields[key]
    check(type, path + '/field', 'undeclared field')
    access('field', key, type, 'frame', undefined, undefined, 'at' in source)
    if (!('at' in source))
      return input({ op: 'field', type, name: key }, s => s.fields.sample(key, s.position))
    const at = expect(resolve(source.at, path + '/at', scope), 'vec3', path + '/at')
    return input({ op: 'field', type, name: key, at: at.ir }, s =>
      s.fields.sample(key, at.read(s) as Context['position']),
    )
  }
  if ('table' in source) {
    record(source, path, ['table', 'column', 'row'])
    const { table, column, row = 'particle' } = source
    id(table, path + '/table')
    id(column, path + '/column')
    const schema = scope.tables[table]
    check(schema, path + '/table', 'undeclared data table')
    check(Object.hasOwn(schema, column), path + '/column', 'undeclared table column')
    check(
      row === 'particle' ||
        row === 'batch' ||
        (typeof row === 'number' && Number.isSafeInteger(row) && row >= 0),
      path + '/row',
      'expected particle, batch or a nonnegative row index',
    )
    const type = schema[column]
    access('table', table, type, 'play', column, row)
    return input({ op: 'table', type, name: table, column, row }, s => {
      const rows = s.tables[table]
      if (!rows?.length) fail(path + '/table', 'missing bound table rows')
      const n = typeof row === 'number' ? row : (row === 'particle' ? s.index : s.burst.index) % rows.length
      if (!rows[n]) fail(path + '/row', 'row exceeds the bound table')
      return rows[n][column]
    })
  }
  if ('channel' in source) {
    record(source, path, ['channel', 'column', 'source', 'fallback'])
    check(
      phase === 'output' || phase === 'update',
      path + '/channel',
      'retained messages are read after publication',
    )
    const { channel, column, source: sender } = source
    id(channel, path + '/channel')
    id(column, path + '/column')
    if (sender !== undefined) name(sender, path + '/source')
    const spec = scope.channels[channel]
    check(spec, path + '/channel', 'undeclared channel')
    check(Object.hasOwn(spec.fields, column), path + '/column', 'undeclared message column')
    const type = spec.fields[column]
    const fallback = typed(source.fallback, type, path + '/fallback')
    access('channel', channel, type, 'retained', column, undefined, false, sender)
    return input(
      { op: 'channel', type, name: channel, column, fallback, ...(sender && { source: sender }) },
      ({ channels }: Context) => {
        const messages = channels[channel]
        if (!messages) return fallback
        for (let i = messages.length - 1; i >= 0; i--) {
          if (sender === undefined || messages[i].source === sender) return messages[i].data[column]
        }
        return fallback
      },
    )
  }
  return fail(path, 'expected an attribute, channel, field, table, particle input or expression')
}

export function link(
  scope: Scope,
  phase: DataPhase,
  source: unknown,
  type: DataType,
  path: string,
  instance?: ModuleInstance,
): Reader {
  const { ir, read } = expect(
    resolve(source, path, { ...scope, phase, instance, budget: { depth: 0, nodes: 0 } }),
    type,
    path,
  )
  return Object.freeze(Object.assign((s: Context) => read(s), { ir: freeze(ir), path }))
}
