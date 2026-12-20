import { Node } from 'three/webgpu'
import { float, vec2, vec3 } from 'three/tsl'
import { MaterialError, plain, pointer } from '../parameters.ts'
import {
  functionCatalog,
  type FunctionName,
  type FunctionParameter,
  type FunctionType,
  type Literal,
} from './catalog.ts'

export type FunctionInput<T extends FunctionType> = Literal<T> | Node<T>
type Spec<K extends FunctionName> = (typeof functionCatalog)[K]['parameters']
type Shape<P> = P extends { type: infer T extends FunctionType } ? T : never
export type FunctionOptions<K extends FunctionName> = {
  readonly [P in keyof Spec<K>]?: FunctionInput<Shape<Spec<K>[P]>>
}
type Nodes<K extends FunctionName> = {
  [P in keyof Spec<K>]: Node<Shape<Spec<K>[P]>>
}

function invalid(
  path: string,
  value: unknown,
  spec: Pick<FunctionParameter, 'type' | 'min' | 'max' | 'integer'>,
): never {
  throw new MaterialError(
    'PARAM_TYPE',
    path,
    value,
    spec,
    'Provide a matching TSL node, a finite number, or a vector of the required length.',
  )
}
function input(
  value: unknown,
  spec: Pick<FunctionParameter, 'type' | 'min' | 'max' | 'integer'>,
  path: string,
): Node {
  if (value instanceof Node) {
    // Operator and varying nodes can defer their final type until TSL build.
    if (
      value.nodeType &&
      value.nodeType !== spec.type &&
      !(value.nodeType === 'color' && spec.type === 'vec3')
    )
      invalid(path, value.nodeType, spec)
    return value
  }
  const count = spec.type === 'float' ? 1 : spec.type === 'vec2' ? 2 : 3
  const components = count === 1 ? [value] : value
  if (!Array.isArray(components) || components.length !== count) invalid(path, value, spec)
  for (let i = 0; i < count; i++) {
    const v = components[i]
    const at = count === 1 ? path : path + '/' + i
    if (
      !Object.hasOwn(components, i) ||
      !Number.isFinite(Math.fround(typeof v === 'number' ? v : NaN)) ||
      (spec.integer && !Number.isSafeInteger(v))
    )
      invalid(at, v, spec)
    if ((spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max)) {
      throw new MaterialError('PARAM_RANGE', at, v, spec, 'Use a value within the declared parameter range.')
    }
  }
  if (count === 1) return float(components[0])
  if (count === 2) return vec2(components[0], components[1])
  return vec3(components[0], components[1], components[2])
}

export function argument<T extends FunctionType>(name: string, type: T, value: FunctionInput<T>): Node<T> {
  return input(value, { type }, '/inputs/' + name) as Node<T>
}

export function options<K extends FunctionName>(
  key: K,
  values: FunctionOptions<K> = {},
  automatic?: () => Node<'float'>,
): Nodes<K> {
  const spec: Readonly<Record<string, FunctionParameter>> = functionCatalog[key].parameters
  if (!plain(values))
    throw new MaterialError('INVALID_INPUTS', '/options', values, 'object', 'Provide an options object.')
  const supplied: Record<string, unknown> = values
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(spec, name))
      throw new MaterialError(
        'UNKNOWN_PARAMETER',
        '/options/' + pointer(name),
        supplied[name],
        Object.keys(spec),
        'Use a property name from the function parameter list.',
      )
  }
  return Object.fromEntries(
    Object.entries(spec).map(([name, port]) => {
      if (!Object.hasOwn(values, name) && port.default === undefined) {
        if (!automatic) throw Error('Missing automatic footprint')
        return [name, automatic()]
      }
      const value = Object.hasOwn(values, name) ? supplied[name] : port.default
      return [name, input(value, port, '/options/' + name)]
    }),
  ) as Nodes<K>
}
