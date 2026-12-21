import type { Coordinate2 as UV, Triple } from '../functions/catalog.ts'
import * as reference from '../functions/reference.ts'
import { invalid, valueTypes } from './checks.ts'
import { execute } from './execute.ts'
import type { CompositionFunctionName, CompositionOperation } from './expressions.ts'
import { compositionInputs, type Instruction, type Operand } from './types.ts'

type Value = number | readonly number[]
type RGBA = readonly [number, number, number, number]
export interface ExpressionValues {
  /** Host-supplied parameters are absolute values, already bounded by their ports. */
  readonly parameters?: Readonly<Record<string, Value>>
  readonly inputs?: Readonly<Partial<Record<keyof typeof compositionInputs, Value>>>
  /** Raw mesh attributes available to the current stage, keyed by attribute name. */
  readonly streams?: Readonly<Record<string, Value>>
  /** Vertex outputs after interpolation at the fragment being evaluated. */
  readonly varyings?: Readonly<Record<string, Value>>
  /** Linear RGBA sampled at normalized screen coordinates, with a top-left origin. */
  readonly sceneColor?: (uv: UV) => RGBA
  /** Positive eye depth in meters. At the current pixel, inputs.sceneDepth takes precedence. */
  readonly sampleSceneDepth?: (uv: UV) => number
  /** Linear RGBA after the host's filtering and color transfer. */
  readonly sample?: (slot: string, uv: UV, level?: number) => RGBA
}

const scalar = (v: Value) => v as number
const vector = (v: Value) => v as readonly number[]
const lane = (v: Value, i: number) => (typeof v === 'number' ? v : v[i])
const fract = (x: number) => x - Math.floor(x)
const saturate = (x: number) => Math.max(0, Math.min(x, 1))
const clamp = (x: number, a: number, b: number) => Math.max(Math.min(a, b), Math.min(x, Math.max(a, b)))
const divide = (a: number, b: number) => (a / Math.max(Math.abs(b), 1e-6)) * Math.sign(b)
const mix = (a: number, b: number, w: number) => a + (b - a) * w
const exp2 = (x: number) => 2 ** clamp(x, -126, 126)
const log2 = (x: number) => Math.log2(Math.max(x, 1e-20))
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0)
function round(x: number) {
  // WGSL rounds halfway cases to the nearest even integer.
  const lo = Math.floor(x)
  return x - lo === 0.5 ? lo + Math.abs(lo % 2) : Math.round(x)
}
function smoothstep(a: number, b: number, x: number) {
  const t = saturate(divide(x - a, b - a))
  return t * t * (3 - 2 * t)
}
function normalize(v: readonly number[]) {
  const size = Math.max(1e-8, Math.hypot(...v))
  return v.map(x => x / size)
}
function pointOnly(index: number, operation: string): never {
  return invalid(
    '/instructions/' + index,
    operation,
    'explicit footprint',
    'Single-point evaluation has no neighboring fragments. Compute derivatives on the GPU or supply an explicit footprint for stripeMask and detailVisibility.',
  )
}
function unary(a: Value, f: (x: number) => number): Value {
  return typeof a === 'number' ? f(a) : a.map(f)
}
function combine(a: Value, b: Value, f: (x: number, y: number, z: number) => number, c: Value = 0): Value {
  const shape = typeof a !== 'number' ? a : typeof b !== 'number' ? b : c
  return typeof shape === 'number'
    ? f(scalar(a), scalar(b), shape)
    : shape.map((_, i) => f(lane(a, i), lane(b, i), lane(c, i)))
}

function operation(op: CompositionOperation<Operand>, read: (arg: Operand) => Value, index: number): Value {
  if ('components' in op) return op.components.flatMap(read)
  const a = read(op.a)
  const x = vector(a)
  if (!('b' in op)) {
    switch (op.op) {
      case 'length':
        return Math.hypot(...x)
      case 'normalize':
        return normalize(x)
      case 'negate':
        return unary(a, t => -t)
      case 'abs':
        return unary(a, Math.abs)
      case 'sign':
        return unary(a, Math.sign)
      case 'oneMinus':
        return unary(a, t => 1 - t)
      case 'saturate':
        return unary(a, saturate)
      case 'floor':
        return unary(a, Math.floor)
      case 'ceil':
        return unary(a, Math.ceil)
      case 'round':
        return unary(a, round)
      case 'fract':
        return unary(a, fract)
      case 'sin':
        return unary(a, Math.sin)
      case 'cos':
        return unary(a, Math.cos)
      case 'atan':
        return unary(a, Math.atan)
      case 'sqrt':
        return unary(a, t => Math.sqrt(Math.max(0, t)))
      case 'log2':
        return unary(a, log2)
      case 'exp2':
        return unary(a, exp2)
      case 'dFdx':
      case 'dFdy':
      case 'fwidth':
        return pointOnly(index, op.op)
    }
  }
  const b = read(op.b)
  if ('c' in op) return combine(a, b, { mix, clamp, smoothstep }[op.op], read(op.c))
  const y = vector(b)
  switch (op.op) {
    case 'add':
      return combine(a, b, (p, q) => p + q)
    case 'subtract':
      return combine(a, b, (p, q) => p - q)
    case 'multiply':
      return combine(a, b, (p, q) => p * q)
    case 'divide':
      return combine(a, b, divide)
    case 'mod':
      return combine(a, b, (p, q) => p - q * Math.floor(divide(p, q)))
    case 'pow':
      return combine(a, b, (p, q) => (p > 0 ? exp2(log2(p) * q) : 0))
    case 'min':
      return combine(a, b, (p, q) => Math.min(p, q))
    case 'max':
      return combine(a, b, (p, q) => Math.max(p, q))
    case 'step':
      return combine(a, b, (p, q) => Number(q >= p))
    case 'dot':
      return dot(x, y)
    case 'cross':
      return [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
    case 'distance':
      return Math.hypot(...x.map((v, i) => v - y[i]))
    case 'reflect': {
      const k = 2 * dot(x, y)
      return x.map((v, i) => v - k * y[i])
    }
  }
}

function edge(inside: number, feather: number) {
  return feather > 0 ? smoothstep(0, Math.max(feather, 1e-6), inside) : Number(inside >= 0)
}
function relative(v: Value, c: Value): UV {
  return [lane(v, 0) - lane(c, 0), lane(v, 1) - lane(c, 1)]
}
type Params = Record<string, Value>
function ring(r: number, p: Params) {
  return edge(scalar(p.width) * 0.5 - Math.abs(r - scalar(p.radius)), scalar(p.feather))
}

// All options here have already passed the same catalogue checks and bounds
// as the TSL evaluator. Reuse the numerical references for the core functions.
const functions: Record<CompositionFunctionName, (args: Value[], p: Params, index: number) => Value> = {
  valueNoise2D: ([uv], p) => reference.valueNoise2D(uv as UV, p),
  heatRamp: ([heat], p) => reference.heatRamp(scalar(heat), p),
  polarUV: ([uv], p) => reference.polarUV(uv as UV, p),
  swirlUV: ([uv], p) => reference.swirlUV(uv as UV, p),
  dissolveEdge: ([field], p) => reference.dissolveEdge(scalar(field), p),
  fresnelMask: ([n, v], p) => reference.fresnelMask(n as Triple, v as Triple, p),
  ribbonMask: ([uv], p) => reference.ribbonMask(uv as UV, p),
  stripeMask: ([phase], p, index) =>
    p.footprint === undefined
      ? pointOnly(index, 'stripeMask')
      : reference.stripeMask(scalar(phase), { duty: scalar(p.duty), footprint: scalar(p.footprint) }),
  detailVisibility: ([coord], p, index) =>
    p.footprint === undefined
      ? pointOnly(index, 'detailVisibility')
      : reference.detailVisibility(scalar(coord), {
          start: scalar(p.start),
          end: scalar(p.end),
          footprint: scalar(p.footprint),
        }),
  rotateUV([uv], p) {
    const [x, y] = relative(uv, p.center),
      a = scalar(p.turns) * (2 * Math.PI)
    return [
      lane(p.center, 0) + x * Math.cos(a) - y * Math.sin(a),
      lane(p.center, 1) + x * Math.sin(a) + y * Math.cos(a),
    ]
  },
  tileUV: ([uv], p) => combine(uv, p.scale, (a, b, c) => a * b + c, p.offset),
  flipbookUV([uv, frame], p) {
    const cols = scalar(p.columns),
      rows = scalar(p.rows)
    const count = cols * rows,
      n = Math.floor(scalar(frame))
    const index = n - Math.floor(n / count) * count
    const origin = [index % cols, rows - 1 - Math.floor(index / cols)]
    return origin.map((cell, i) => {
      const pad = lane(p.inset, i)
      return (cell + mix(pad, 1 - pad, saturate(lane(uv, i)))) / (i ? rows : cols)
    })
  },
  discMask: ([uv], p) => edge(scalar(p.radius) - Math.hypot(...relative(uv, p.center)), scalar(p.feather)),
  ringMask: ([uv], p) => ring(Math.hypot(...relative(uv, p.center)), p),
  arcMask([uv], p) {
    const sweep = scalar(p.sweep)
    if (sweep <= 0 || scalar(p.width) <= 0) return 0
    const [t, r] = reference.polarUV(uv as UV, { center: p.center as UV, rotation: -fract(scalar(p.start)) })
    return ring(r, p) * (sweep === 1 ? 1 : edge(Math.min(t, sweep - t), scalar(p.endFeather)))
  },
  boxMask([uv], p) {
    const size = vector(p.extent),
      radius = Math.min(scalar(p.corner), ...size)
    const [x, y] = relative(uv, p.center).map((v, i) => Math.abs(v) - size[i] + radius)
    const d = Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0)
    return edge(radius - d, scalar(p.feather))
  },
  remap([v], p) {
    const [a, b] = vector(p.source),
      [c, d] = vector(p.target)
    return mix(c, d, divide(scalar(v) - a, b - a))
  },
  heightBlend([base, layer, weight], p) {
    const w = saturate(scalar(weight))
    if (w === 0 || w === 1) return w
    const cut = (1 + saturate(scalar(base)) - saturate(scalar(layer))) / 2
    const width = scalar(p.width),
      span = Math.max(width, 1e-6)
    return width > 0 ? saturate((w - cut * (1 - span)) / span) : Number(w >= cut)
  },
  colorRamp: ([v], p) => combine(p.low, p.high, mix, saturate(scalar(v))),
  luminance: ([v]) => dot(vector(v), [0.2126, 0.7152, 0.0722]),
  unpackNormal([rg], p) {
    const [x, y] = vector(rg).map(v => (saturate(v) * 2 - 1) * scalar(p.strength))
    return normalize([x, y, Math.sqrt(Math.max(1 - x * x - y * y, 0))])
  },
  depthFade: ([a, b], p) => saturate((scalar(b) - scalar(a)) / scalar(p.distance)),
}

function checked(value: Value | undefined, width: number, path: string): Value {
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(Math.fround(v))
  if (width === 1 && finite(value)) return value as number
  if (
    width >= 2 &&
    width <= 4 &&
    Array.isArray(value) &&
    value.length === width &&
    Array.from(value).every(finite)
  )
    return value
  return invalid(
    path,
    value,
    valueTypes[width - 1],
    'Provide a value with the declared number of finite components.',
  )
}

/** Single-point reference on the same lowered operands as the shader. No
 * implicit texture filtering, neighboring fragments or synthetic scene data. */
export function evaluateExpressionValues(instructions: readonly Instruction[], values: ExpressionValues) {
  let centerDepth: Value | undefined
  function scene(target: 'color' | 'depth', uv: Value): Value {
    const color = target === 'color'
    const key = color ? 'sceneColor' : 'sampleSceneDepth'
    const sample: ((uv: UV) => Value) | undefined = values[key]
    const path = '/' + key
    if (typeof sample !== 'function')
      return invalid(path, sample, 'function', 'Provide a scene sampler for the selected resource.')
    const coords = checked(uv, 2, path + '/uv') as UV
    return checked(sample.call(values, coords), color ? 4 : 1, path)
  }
  return execute<Value>(instructions, {
    functions,
    operation,
    literal: value => value,
    host(ref, operand) {
      if ('input' in ref) {
        const input = values.inputs?.[ref.input]
        if (ref.input === 'sceneDepth' && input === undefined) {
          centerDepth ??= scene('depth', checked(values.inputs?.screenUV, 2, '/inputs/screenUV'))
          return centerDepth
        }
        const width = valueTypes.indexOf(compositionInputs[ref.input]) + 1
        return checked(input, width, '/inputs/' + ref.input)
      }
      const width = valueTypes.indexOf(operand.sourceType ?? operand.type) + 1
      if ('stream' in ref) return checked(values.streams?.[ref.stream], width, '/streams/' + ref.stream)
      if ('varying' in ref) return checked(values.varyings?.[ref.varying], width, '/varyings/' + ref.varying)
      return checked(values.parameters?.[ref.param], width, '/parameters/' + ref.param)
    },
    swizzle(v, channels) {
      const indices = Array.from(channels, c => 'xyzw'.indexOf(c))
      if (!Array.isArray(v) || indices.some(i => i < 0 || i >= v.length)) {
        return invalid('/channels', channels, v, 'The selected component is outside the vector.')
      }
      const components = indices.map(i => v[i])
      return components.length === 1 ? components[0] : components
    },
    bound(value, { min = -Infinity, max = Infinity, integer }) {
      return unary(value, x => (integer ? round(clamp(x, min, max)) : clamp(x, min, max)))
    },
    sample(name, uv, level) {
      const at = '/textures/' + name
      if (!values.sample)
        return invalid(at, name, 'sample', 'Provide a texture sampler that returns linear RGBA values.')
      const coords = checked(uv, 2, at + '/uv') as UV
      const mip = level === undefined ? undefined : Math.max(0, scalar(checked(level, 1, at + '/level')))
      return checked(values.sample(name, coords, mip), 4, at)
    },
    scene,
  })
}
