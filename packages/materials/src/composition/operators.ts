import { choice, expect, invalid, object, valueTypes } from './checks.ts'
import { compositionOperators as ops, type CompositionOperation } from './expressions.ts'
import type { Operand } from './types.ts'

const all = [...ops.unary, ...ops.binary, ...ops.ternary, ...ops.construct]
type Op = (typeof all)[number]
const matches = <T extends Op>(entries: readonly T[], op: Op): op is T => entries.some(item => item === op)
type Read = (raw: unknown, path: string) => Operand
export type Stage = 'fragment' | 'vertex'
export function isDerivative(op: Op) {
  return op === 'dFdx' || op === 'dFdy' || op === 'fwidth'
}

export function operation(
  node: Record<string, unknown>,
  at: string,
  stage: Stage,
  read: Read,
  emit: (instruction: CompositionOperation<Operand>, type: Operand['type']) => Operand,
): Operand {
  const op = choice(node.op, all, at + '/op')
  if (matches(ops.construct, op)) {
    object(node, at, ['op', 'components'])
    const path = at + '/components'
    const width = valueTypes.indexOf(op) + 1
    if (!Array.isArray(node.components) || node.components.length < 2 || node.components.length > width) {
      return invalid(
        path,
        node.components,
        op,
        'Vector construction requires at least two inputs whose components fill the result.',
      )
    }
    const components = node.components.map((value, i) => read(value, path + '/' + i))
    const count = components.reduce((sum, x) => sum + valueTypes.indexOf(x.type) + 1, 0)
    if (count !== width)
      invalid(path, count, width, 'The total component count must match the output vector width.')
    return emit({ op, components }, op)
  }
  const a = read(node.a, at + '/a')
  const vector = () => {
    if (a.type === 'float') invalid(at + '/a', a.type, 'vector', 'This operation requires a vector.')
  }
  if (matches(ops.unary, op)) {
    object(node, at, ['op', 'a'])
    if (op === 'length' || op === 'normalize') vector()
    if (isDerivative(op) && stage !== 'fragment')
      invalid(at + '/op', op, 'fragment', 'Derivatives are available only in the fragment stage.')
    return emit({ op, a }, op === 'length' ? 'float' : a.type)
  }
  const b = read(node.b, at + '/b')
  if (matches(ops.binary, op)) {
    object(node, at, ['op', 'a', 'b'])
    if (op === 'dot' || op === 'distance' || op === 'reflect') vector()
    if (op === 'cross') expect(a, at + '/a', 'vec3')
    const broadcast =
      (op === 'multiply' && (a.type === 'float' || b.type === 'float')) ||
      (op === 'step' && a.type === 'float') ||
      ((op === 'divide' || op === 'pow' || op === 'mod' || op === 'min' || op === 'max') &&
        b.type === 'float')
    if (!broadcast) expect(b, at + '/b', a.type)
    return emit(
      { op, a, b },
      op === 'dot' || op === 'distance' ? 'float' : a.type === 'float' ? b.type : a.type,
    )
  }
  object(node, at, ['op', 'a', 'b', 'c'])
  const c = read(node.c, at + '/c')
  if (op === 'mix') {
    expect(b, at + '/b', a.type)
    if (c.type !== 'float') expect(c, at + '/c', a.type)
  } else if (op === 'clamp') {
    if (b.type !== 'float') expect(b, at + '/b', a.type)
    expect(c, at + '/c', b.type)
  } else {
    expect(b, at + '/b', a.type)
    if (a.type !== 'float') expect(c, at + '/c', a.type)
  }
  return emit({ op, a, b, c }, op === 'smoothstep' ? c.type : a.type)
}
