/** Data consumed by tools, adapters and Three.js materials. This module never loads Three.js. */
import type { MaterialProgramSpec, MaterialRenderState } from './material-contract.generated.ts'

export type Vector3Value = readonly [number, number, number]
export type Color3 = Vector3Value
type Meta = {
  readonly description: string
  readonly animatable: boolean
  /** A supplied value replaces the resolved parameter in its declared units. */
  readonly mode: 'absolute'
  readonly stage: 'fragment'
}
export type Variant = {
  readonly label: string
  readonly description: string
  readonly defaults: Readonly<Record<string, number | Color3>>
}
export type Parameter = Meta &
  (
    | {
        readonly type: 'enum'
        readonly unit: 'preset'
        readonly default: string
        readonly animatable: false
        readonly variants: Readonly<Record<string, Variant>>
      }
    | {
        readonly type: 'float' | 'integer'
        readonly unit: string
        readonly min: number
        readonly max: number
        readonly default: number
      }
    | {
        readonly type: 'color'
        readonly unit: 'linear-srgb'
        readonly min: 0
        readonly max: 1
        readonly default: Color3
      }
    | {
        readonly type: 'vec3'
        readonly unit: string
        readonly min: number
        readonly max: number
        readonly default: Vector3Value
      }
  )
export type Parameters = Readonly<Record<string, Parameter>>
export type Values<S extends Parameters> = {
  -readonly [K in keyof S]: S[K] extends { readonly type: 'enum'; readonly variants: infer V }
    ? keyof V & string
    : S[K]['type'] extends 'color' | 'vec3'
      ? Vector3Value
      : number
}
export type Options<S extends Parameters> = Partial<Values<S>>
export type MaterialResource = MaterialRenderState['resources'][number]

export interface Description {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly tags: readonly string[]
  readonly base: 'MeshStandardNodeMaterial' | 'MeshBasicNodeMaterial' | 'MeshPhysicalNodeMaterial'
  readonly requirements: MaterialProgramSpec['requirements'] & {
    readonly usesFragmentDerivatives: boolean
    readonly lighting: 'lit' | 'unlit' | 'transmission'
  }
  readonly parameters: Parameters
  /** Native state. A program may explicitly request the blended particle pass. */
  readonly render: MaterialRenderState
}

/** Paths use JSON Pointer relative to the input document. */
export class MaterialError extends Error {
  readonly code: string
  readonly path: string
  readonly expected: unknown
  readonly received: unknown
  readonly hint: string
  constructor(code: string, path: string, received: unknown, expected: unknown, hint: string) {
    super(code + ' at ' + (path || '/') + ' — ' + hint)
    this.name = 'MaterialError'
    this.code = code
    this.path = path
    this.received = received
    this.expected = expected
    this.hint = hint
  }
  toJSON() {
    return {
      code: this.code,
      path: this.path,
      received: this.received,
      expected: this.expected,
      hint: this.hint,
    }
  }
}

export const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1')
export const plain = (x: unknown): x is Record<string, unknown> =>
  x !== null &&
  typeof x === 'object' &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)

export function requireAttributes(id: string, required: readonly string[], available: readonly string[]) {
  const missing = required.filter(key => !available.includes(key))
  if (missing.length)
    throw new MaterialError(
      'MISSING_ATTRIBUTE',
      '/geometry/attributes',
      available,
      missing,
      id + ' requires the following geometry attributes: ' + missing.join(', ') + '.',
    )
}

export function checked<S extends Parameters, K extends keyof S & string>(
  spec: S,
  key: K,
  value: unknown,
  prefix = '/inputs',
): Values<S>[K] {
  const path = prefix + '/' + pointer(key)
  if (!Object.hasOwn(spec, key)) {
    throw new MaterialError(
      'UNKNOWN_PARAMETER',
      path,
      value,
      Object.keys(spec),
      'Use a name from the parameter table.',
    )
  }
  const item = spec[key]
  if (item.type === 'enum') {
    const ids = Object.keys(item.variants)
    if (typeof value !== 'string' || !Object.hasOwn(item.variants, value)) {
      throw new MaterialError(
        'PARAM_ENUM',
        path,
        value,
        ids,
        'Choose one of the available variants: ' + ids.join(', ') + '.',
      )
    }
    return value as unknown as Values<S>[K]
  }
  if (item.type === 'color' || item.type === 'vec3') {
    const ok =
      Array.isArray(value) &&
      value.length === 3 &&
      [0, 1, 2].every(
        i =>
          Object.hasOwn(value, i) &&
          Number.isFinite(value[i]) &&
          value[i] >= item.min &&
          value[i] <= item.max,
      )
    if (!ok) {
      throw new MaterialError(
        'PARAM_TYPE',
        path,
        value,
        { type: item.type, unit: item.unit, min: item.min, max: item.max },
        item.type === 'color'
          ? 'Provide three linear sRGB components in the range [0, 1].'
          : 'Provide three finite components in the range [' + item.min + ', ' + item.max + '].',
      )
    }
    return Object.freeze([...value]) as unknown as Values<S>[K]
  }
  const expected = { type: item.type, min: item.min, max: item.max, unit: item.unit }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (item.type === 'integer' && !Number.isSafeInteger(value))
  ) {
    throw new MaterialError(
      'PARAM_TYPE',
      path,
      value,
      expected,
      item.type === 'integer' ? 'Use a safe integer.' : 'Use a finite number.',
    )
  }
  if (value < item.min || value > item.max) {
    throw new MaterialError(
      'PARAM_RANGE',
      path,
      value,
      expected,
      'Use a value in the range [' + item.min + ', ' + item.max + '] ' + item.unit + '.',
    )
  }
  return value as unknown as Values<S>[K]
}

export function resolveOptions<S extends Parameters>(
  spec: S,
  options: unknown = {},
  prefix = '/inputs',
): Values<S> {
  if (!plain(options))
    throw new MaterialError('INVALID_INPUTS', prefix, options, 'object', 'Inputs must be a plain object.')
  for (const key of Object.keys(options))
    if (!Object.hasOwn(spec, key)) checked(spec, key, options[key], prefix)
  let defaults: Variant['defaults'] = {}
  const selector = spec.preset
  if (selector?.type === 'enum') {
    const id = checked(
      spec,
      'preset',
      Object.hasOwn(options, 'preset') ? options.preset : selector.default,
      prefix,
    ) as unknown as string
    defaults = selector.variants[id].defaults
  }
  return Object.fromEntries(
    Object.keys(spec).map(key => [
      key,
      checked(
        spec,
        key,
        Object.hasOwn(options, key)
          ? options[key]
          : Object.hasOwn(defaults, key)
            ? defaults[key]
            : spec[key].default,
        prefix,
      ),
    ]),
  ) as Values<S>
}

export function timeSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new MaterialError(
      'INVALID_TIME',
      '/time',
      value,
      { type: 'float', min: 0, unit: 's' },
      'Sample time must be a finite, nonnegative number of seconds.',
    )
  }
  return value
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) freeze(v)
    Object.freeze(value)
  }
  return value
}

/** Literal descriptors contain data only. Check the defaults before exposing them. */
export function defineMaterial<const T extends Description>(entry: T): T {
  if (!/^[A-Z][A-Za-z0-9]*Material@[1-9][0-9]*$/.test(entry.id))
    throw new Error('Invalid material id ' + entry.id)
  for (const [name, p] of Object.entries(entry.parameters)) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(name) || name === 'time' || name in Object.prototype)
      throw new Error('Reserved material key ' + name)
    if (p.type === 'enum') {
      if (name !== 'preset' || !plain(p.variants) || !Object.keys(p.variants).length)
        throw Error('Invalid preset selector')
      checked(entry.parameters, name, p.default)
      for (const [id, variant] of Object.entries(p.variants)) {
        if (
          !/^[a-z][a-zA-Z0-9]*$/.test(id) ||
          id in Object.prototype ||
          !variant.label ||
          !variant.description ||
          !plain(variant.defaults)
        )
          throw Error('Invalid preset ' + id)
        for (const [k, value] of Object.entries(variant.defaults)) {
          if (k === name) throw Error('A preset cannot override its own selector')
          checked(entry.parameters, k, value, '/variants/' + id + '/defaults')
          if (id === p.default && JSON.stringify(value) !== JSON.stringify(entry.parameters[k].default))
            throw Error('Inconsistent default for ' + id + '/' + k)
        }
      }
    }
    if (
      p.type !== 'color' &&
      p.type !== 'enum' &&
      (!Number.isFinite(p.min) || !Number.isFinite(p.max) || p.max < p.min)
    )
      throw new Error('Invalid range for ' + name)
    if (p.animatable && p.type === 'integer') throw new Error('Integer parameters are static: ' + name)
    if (!p.description || !p.unit) throw new Error('Missing parameter documentation for ' + name)
  }
  resolveOptions(entry.parameters)
  return freeze(entry)
}
