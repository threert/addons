import { check, child } from '../error.ts'
import { record } from '../source.ts'
import type { Value, Vec3 } from '../types.ts'
import type { Context } from './plan.ts'
import type { Comparison, DataIR, DataType, NumericIR } from './types.ts'
import { validateValue, vec } from './values.ts'

type NumericOp = Extract<DataIR, { type: DataType; args: readonly DataIR[] }>['op']
type Compute = (s: Context) => Value
export type Read = { type: DataType; ir: NumericIR; read: Compute }
type Resolve = (source: unknown, path: string) => Read
type Predicate = { ir: DataIR; read: (s: Context) => boolean }
export type Budget = { depth: number; nodes: number }

// Measure the expanded tree. An argument used twice costs two evaluations.
// A predicate and its numeric children share the containing read's budget.
export function checkedNode<T>(budget: Budget, path: string, visit: () => T): T {
  check(++budget.depth <= 64, path, 'data expression exceeds 64 levels')
  check(++budget.nodes <= 4096, path, 'data expression exceeds 4096 nodes')
  const value = visit()
  budget.depth--
  return value
}

export function promote(input: Read): Read {
  if (input.type !== 'uint') return input
  const { ir, read } = input
  // Fold constant casts so an author writing "1" in a float port gets a float literal.
  return {
    type: 'float',
    read,
    ir: ir.op === 'literal' ? { ...ir, type: 'float' } : { op: 'float', type: 'float', args: [ir] },
  }
}
export function expect(input: Read, type: DataType, path: string): Read {
  const r = type === 'float' ? promote(input) : input
  check(r.type === type, path, 'expected ' + type + ', got ' + r.type)
  return r
}

const tests: Record<Comparison, (a: number, b: number) => boolean> = {
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  eq: (a, b) => a === b,
  ne: (a, b) => a !== b,
}
function operands(raw: unknown, count: number, path: string): unknown[] {
  check(Array.isArray(raw) && raw.length === count, path, 'expected ' + count + ' operands')
  return raw
}

function predicate(source: unknown, path: string, resolve: Resolve, budget: Budget): Predicate {
  return checkedNode(budget, path, () => condition(source, path, resolve, budget))
}
function condition(source: unknown, path: string, resolve: Resolve, budget: Budget): Predicate {
  record(source, path)
  const op = Object.keys(source)[0]
  const p = child(path, op ?? '')
  record(source, path, [op])
  if (op === 'not') {
    const a = predicate(source[op], p, resolve, budget)
    return { ir: { type: 'bool', op, args: [a.ir] }, read: s => !a.read(s) }
  }
  check(
    op === 'and' || op === 'or' || Object.hasOwn(tests, op),
    path,
    'expected a comparison or logical expression',
  )
  const [left, right] = operands(source[op], 2, p)
  if (op === 'and' || op === 'or') {
    const a = predicate(left, p + '/0', resolve, budget),
      b = predicate(right, p + '/1', resolve, budget)
    return {
      ir: { type: 'bool', op, args: [a.ir, b.ir] },
      read: op === 'and' ? s => a.read(s) && b.read(s) : s => a.read(s) || b.read(s),
    }
  }
  let a = resolve(left, p + '/0'),
    b = resolve(right, p + '/1')
  check(a.type !== 'vec3' && b.type !== 'vec3', p, 'comparison expects two scalars')
  if (a.type !== b.type) {
    a = promote(a)
    b = promote(b)
  }
  const comparison = op as Comparison,
    test = tests[comparison]
  return {
    ir: { type: 'bool', op: comparison, args: [a.ir, b.ir] },
    read: s => test(a.read(s) as number, b.read(s) as number),
  }
}

type Binary = (x: number, y: number) => number
type Ternary = (x: number, y: number, z: number) => number
const binary = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => (b === 0 ? 0 : a / b),
  min: Math.min,
  max: Math.max,
} satisfies Record<string, Binary>
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi)
const ternary = {
  clamp,
  mix: (a, b, t) => a + (b - a) * t,
  smoothstep: (a, b, x) => {
    if (a === b) return x < a ? 0 : 1
    const t = clamp((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)
  },
} satisfies Record<string, Ternary>
const lane = (x: Value, i: number) => (typeof x === 'number' ? x : x[i])
function pair(fn: Binary, x: Value, y: Value): Value {
  if (typeof x === 'number' && typeof y === 'number') return fn(x, y)
  return vec(fn(lane(x, 0), lane(y, 0)), fn(lane(x, 1), lane(y, 1)), fn(lane(x, 2), lane(y, 2)))
}
function triple(fn: Ternary, x: Value, y: Value, z: Value): Value {
  if (typeof x === 'number' && typeof y === 'number' && typeof z === 'number') return fn(x, y, z)
  return vec(
    fn(lane(x, 0), lane(y, 0), lane(z, 0)),
    fn(lane(x, 1), lane(y, 1), lane(z, 1)),
    fn(lane(x, 2), lane(y, 2), lane(z, 2)),
  )
}
function normalize([x, y, z]: Vec3): Vec3 {
  const n = Math.hypot(x, y, z)
  return n ? vec(x / n, y / n, z / n) : vec(0, 0, 0)
}
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

// Check each evaluated operation, even if its result would later be masked by
// min/max or a zero divisor. Branches not taken by an if are never evaluated.
function operation(op: NumericOp, type: DataType, args: readonly DataIR[], fn: Compute, path: string): Read {
  return {
    type,
    ir: { op, type, args },
    read: s => {
      const value = fn(s)
      validateValue(value, type, path)
      return value
    },
  }
}
const same = (a: Read, b: Read) => (a.type === 'vec3') === (b.type === 'vec3')
const widest = (args: Read[]): DataType =>
  args.some(a => a.type === 'vec3') ? 'vec3' : args.every(a => a.type === 'uint') ? 'uint' : 'float'
const normalized = (args: Read[], type: DataType) => (type === 'uint' ? args : args.map(promote))

export function operator(
  source: Record<string, unknown>,
  path: string,
  resolve: Resolve,
  budget: Budget,
): Read | undefined {
  const key = Object.keys(source).find(
    k =>
      Object.hasOwn(binary, k) ||
      Object.hasOwn(ternary, k) ||
      k === 'if' ||
      k === 'length' ||
      k === 'normalize' ||
      k === 'dot' ||
      k === 'component' ||
      k === 'vec3',
  )
  if (!key) return
  record(source, path, [key])
  const p = child(path, key),
    raw = source[key]
  if (key === 'if') {
    const [cond, left, right] = operands(raw, 3, p)
    const test = predicate(cond, p + '/0', resolve, budget)
    const args = [resolve(left, p + '/1'), resolve(right, p + '/2')]
    check(same(args[0], args[1]), p, 'branches must have matching types')
    const type = widest(args),
      [a, b] = normalized(args, type)
    return {
      type,
      ir: { op: key, type, args: [test.ir, a.ir, b.ir] },
      read: s => (test.read(s) ? a.read(s) : b.read(s)),
    }
  }
  if (key === 'length' || key === 'normalize') {
    const a = expect(resolve(raw, p), 'vec3', p)
    return key === 'length'
      ? operation(key, 'float', [a.ir], s => Math.hypot(...(a.read(s) as Vec3)), p)
      : operation(key, 'vec3', [a.ir], s => normalize(a.read(s) as Vec3), p)
  }
  if (key === 'dot' || key === 'component') {
    const [x, y] = operands(raw, 2, p)
    const a = expect(resolve(x, p + '/0'), 'vec3', p + '/0')
    if (key === 'component') {
      check(y === 0 || y === 1 || y === 2, p + '/1', 'expected a vector component index from 0 to 2')
      return operation(
        key,
        'float',
        [a.ir, { op: 'literal', type: 'uint', value: y }],
        s => (a.read(s) as Vec3)[y],
        p,
      )
    }
    const b = expect(resolve(y, p + '/1'), 'vec3', p + '/1')
    return operation(key, 'float', [a.ir, b.ir], s => dot(a.read(s) as Vec3, b.read(s) as Vec3), p)
  }
  const args = operands(raw, Object.hasOwn(binary, key) ? 2 : 3, p).map((v, i) => resolve(v, child(p, i)))
  if (key === 'vec3') {
    const [a, b, c] = args.map((v, i) => expect(v, 'float', child(p, i)))
    return operation(
      key,
      'vec3',
      [a.ir, b.ir, c.ir],
      s => vec(a.read(s) as number, b.read(s) as number, c.read(s) as number),
      p,
    )
  }
  let type = widest(args)
  if (Object.hasOwn(binary, key)) {
    const op = key as keyof typeof binary
    if (op !== 'mul' && op !== 'div')
      check(same(args[0], args[1]), p, op + ' expects two scalars or two vectors')
    if ((op === 'div' || op === 'sub') && type === 'uint') type = 'float'
    const [a, b] = normalized(args, type),
      fn = binary[op]
    return operation(op, type, [a.ir, b.ir], s => pair(fn, a.read(s), b.read(s)), p)
  }
  const op = key as keyof typeof ternary
  if (op === 'clamp') {
    check(
      same(args[1], args[2]) && (args[0].type === 'vec3' || args[1].type !== 'vec3'),
      p,
      'expected matching bounds for clamp',
    )
  } else {
    if (op === 'smoothstep')
      check(
        same(args[0], args[1]) && (args[2].type === 'vec3' || args[0].type !== 'vec3'),
        p,
        'expected matching edges for smoothstep',
      )
    else
      check(
        same(args[0], args[1]) && (args[0].type === 'vec3' || args[2].type !== 'vec3'),
        p,
        'expected matching values for mix',
      )
    if (type === 'uint') type = 'float'
  }
  const [a, b, c] = normalized(args, type),
    fn = ternary[op]
  return operation(op, type, [a.ir, b.ir, c.ir], s => triple(fn, a.read(s), b.read(s), c.read(s)), p)
}
