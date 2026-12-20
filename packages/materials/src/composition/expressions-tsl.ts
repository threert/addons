import type { Node } from 'three/webgpu'
import { float, mix, smoothstep, step, vec2, vec3, vec4 } from 'three/tsl'
import type { FunctionName } from '../functions/catalog.ts'
import { polarUV } from '../functions/nodes.ts'
import { valueTypes } from './checks.ts'
import type { CompositionFunctionName, CompositionOperation } from './expressions.ts'
import type { Operand } from './types.ts'

type Scalar = Node<'float'>
type UV = Node<'vec2'>
type Vector = Node<'vec3'>
type Params = Record<string, Node>
export type Invoke = (args: Node[], parameters: Params) => Node

// Keep a finite value at common singularities. Multiplication by sign(0)
// returns zero at an exact zero denominator without a divergent branch.
const divide = (a: Scalar, b: Scalar) => a.div(b.abs().max(1e-6)).mul(b.sign())
function edge(inside: Scalar, feather: Scalar) {
  return feather
    .greaterThan(0)
    .select(smoothstep(0, feather.max(1e-6), inside), inside.greaterThanEqual(0).toFloat())
}
const relative = (uv: Node, p: Params) => (uv as UV).sub(p.center as UV)
function ring(distance: Scalar, p: Params) {
  const offset = distance.sub(p.radius as Scalar).abs()
  return edge((p.width as Scalar).mul(0.5).sub(offset), p.feather as Scalar)
}

export const builtins: Record<Exclude<CompositionFunctionName, FunctionName>, Invoke> = {
  rotateUV([uv], p) {
    const offset = relative(uv, p),
      a = (p.turns as Scalar).mul(Math.PI * 2)
    const c = a.cos(),
      s = a.sin()
    return (p.center as UV).add(
      vec2(offset.x.mul(c).sub(offset.y.mul(s)), offset.x.mul(s).add(offset.y.mul(c))),
    )
  },
  tileUV: ([uv], p) => (uv as UV).mul(p.scale as UV).add(p.offset as UV),
  flipbookUV([uv, frame], p) {
    const columns = p.columns as Scalar,
      rows = p.rows as Scalar,
      inset = p.inset as UV
    // TSL float mod uses floor, so frame -0.1 selects the last cell.
    const index = (frame as Scalar).floor().mod(columns.mul(rows))
    const row = index.div(columns).floor()
    const origin = vec2(index.sub(row.mul(columns)), rows.sub(1).sub(row))
    const local = mix(inset, inset.oneMinus(), (uv as UV).saturate())
    return origin.add(local).div(vec2(columns, rows))
  },
  discMask: ([uv], p) => edge((p.radius as Scalar).sub(relative(uv, p).length()), p.feather as Scalar),
  ringMask: ([uv], p) => ring(relative(uv, p).length(), p),
  arcMask([uv], p) {
    const sweep = p.sweep as Scalar
    const polar = polarUV(uv as UV, {
      center: p.center as UV,
      rotation: (p.start as Scalar).fract().negate(),
    })
    const ends = edge(polar.x.min(sweep.sub(polar.x)), p.endFeather as Scalar)
    const angular = sweep.equal(1).select(float(1), ends)
    const visible = sweep.greaterThan(0).and((p.width as Scalar).greaterThan(0))
    return visible.select(ring(polar.y, p).mul(angular), float(0))
  },
  boxMask([uv], p) {
    const size = p.extent as UV,
      radius = (p.corner as Scalar).min(size.x.min(size.y))
    const d = relative(uv, p).abs().sub(size).add(radius)
    const outside = d.max(0).length().add(d.x.max(d.y).min(0))
    return edge(radius.sub(outside), p.feather as Scalar)
  },
  remap([value], p) {
    const source = p.source as UV,
      target = p.target as UV
    const t = divide((value as Scalar).sub(source.x), source.y.sub(source.x))
    return mix(target.x, target.y, t)
  },
  heightBlend([base, layer, weight], p) {
    const w = (weight as Scalar).saturate(),
      width = p.width as Scalar
    const cut = (base as Scalar)
      .saturate()
      .sub((layer as Scalar).saturate())
      .add(1)
      .mul(0.5)
    // Slide the whole transition inside [0,1] even for maximum height contrast.
    const span = width.max(1e-6)
    const ramp = w.sub(cut.mul(span.oneMinus())).div(span).saturate()
    const blended = width.greaterThan(0).select(ramp, step(cut, w))
    return w.equal(0).or(w.equal(1)).select(w, blended)
  },
  colorRamp: ([value], p) => mix(p.low as Vector, p.high as Vector, (value as Scalar).saturate()),
  luminance: ([rgb]) => (rgb as Vector).dot(vec3(0.2126, 0.7152, 0.0722)),
  unpackNormal([rg], p) {
    const xy = (rg as UV)
      .saturate()
      .mul(2)
      .sub(1)
      .mul(p.strength as Scalar)
    return vec3(xy, xy.dot(xy).oneMinus().max(0).sqrt()).normalize()
  },
  depthFade: ([surface, background], p) =>
    (background as Scalar)
      .sub(surface as Scalar)
      .div(p.distance as Scalar)
      .saturate(),
}

function construct(width: 'vec2' | 'vec3' | 'vec4', parts: readonly Operand[], read: Read) {
  const lanes: Scalar[] = []
  const names = ['x', 'y', 'z', 'w'] as const
  for (const part of parts) {
    const source = read(part)
    if (part.type === 'float') lanes.push(source as Scalar)
    else
      for (let i = 0; i <= valueTypes.indexOf(part.type); i++) lanes.push((source as Node<'vec4'>)[names[i]])
  }
  const [x, y, z, w] = lanes
  return width === 'vec2' ? vec2(x, y) : width === 'vec3' ? vec3(x, y, z) : vec4(x, y, z, w)
}
type Read = (operand: Operand) => Node

/** Dimensions were checked by operation(). Scalar casts here select TypeScript
 * overloads for componentwise expressions whose real widths TSL infers. */
export function expression(op: CompositionOperation<Operand>, read: Read): Node {
  if ('components' in op) return construct(op.op, op.components, read)
  const left = read(op.a),
    a = left as Scalar
  if (!('b' in op)) {
    switch (op.op) {
      case 'negate':
        return a.negate()
      case 'abs':
        return a.abs()
      case 'sign':
        return a.sign()
      case 'oneMinus':
        return a.oneMinus()
      case 'saturate':
        return a.saturate()
      case 'floor':
        return a.floor()
      case 'ceil':
        return a.ceil()
      case 'round':
        return a.round()
      case 'fract':
        return a.fract()
      case 'sin':
        return a.sin()
      case 'cos':
        return a.cos()
      case 'atan':
        return a.atan()
      case 'sqrt':
        return a.max(0).sqrt()
      case 'log2':
        return a.max(1e-20).log2()
      case 'exp2':
        return a.clamp(-126, 126).exp2()
      case 'length':
        return (left as Vector).length()
      case 'normalize':
        return (left as Vector).div((left as Vector).length().max(1e-8))
      case 'dFdx':
        return a.dFdx()
      case 'dFdy':
        return a.dFdy()
      case 'fwidth':
        return a.fwidth()
    }
  }
  const right = read(op.b),
    b = right as Scalar
  if ('c' in op) {
    const c = read(op.c) as Scalar
    switch (op.op) {
      case 'mix':
        return mix(a, b, c)
      case 'clamp':
        return a.max(b.min(c)).min(b.max(c))
      case 'smoothstep': {
        const t = divide(c.sub(a), b.sub(a)).saturate()
        return t.mul(t).mul(t.mul(-2).add(3))
      }
    }
  }
  switch (op.op) {
    case 'add':
      return a.add(b)
    case 'subtract':
      return a.sub(b)
    case 'multiply':
      return a.mul(b)
    case 'divide':
      return divide(a, b)
    case 'mod':
      return a.sub(b.mul(divide(a, b).floor()))
    case 'pow':
      return a.max(1e-20).log2().mul(b).clamp(-126, 126).exp2().mul(a.max(0).sign())
    case 'min':
      return a.min(b)
    case 'max':
      return a.max(b)
    case 'step':
      return step(a, b)
    case 'dot':
      return (left as Vector).dot(right as Vector)
    case 'cross':
      return (left as Vector).cross(right as Vector)
    case 'distance':
      return (left as Vector).distance(right as Vector)
    case 'reflect':
      return (left as Vector).reflect(right as Vector)
  }
}
