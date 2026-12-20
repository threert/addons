import { scalarUnits, type ScalarUnit } from './core.ts'

/** A shared, host-owned collection. Values are plain numbers in shader units.
 * No renderer or singleton lives in this module. */
export type ParameterVector = readonly [number, number, number]
export type ParameterValue = number | ParameterVector
export type ParameterDefinition =
  | {
      readonly type: 'float'
      readonly unit: ScalarUnit
      readonly range: readonly [number, number]
      readonly default: number
    }
  | {
      readonly type: 'vec3'
      readonly unit: ScalarUnit
      readonly range: readonly [number, number]
      readonly default: ParameterVector
    }
  | { readonly type: 'color'; readonly space: 'linear-srgb'; readonly default: ParameterVector }
export type ParameterLayout = Readonly<Record<string, ParameterDefinition>>
type ValueFor<D> = D extends { type: 'float' } ? number : ParameterVector
export type ParameterValues<L extends ParameterLayout = ParameterLayout> = {
  readonly [K in keyof L]: ValueFor<L[K]>
}
export interface ParameterSnapshot<L extends ParameterLayout = ParameterLayout> {
  readonly version: number
  readonly values: ParameterValues<L>
}
/** Structural across authoring, materials and VFX. No instanceof or package singleton. */
export interface ParameterSource {
  readonly definitions: ParameterLayout
  snapshot(): ParameterSnapshot
}
export class CollectionError extends Error {
  readonly pointer: string
  readonly expected: string
  constructor(path: string, expected: string) {
    super((path || '/') + ' ' + expected)
    this.name = 'CollectionError'
    this.pointer = path
    this.expected = expected
  }
}
const fail = (path: string, message: string): never => {
  throw new CollectionError(path, message)
}
const at = (path: string, key: string) => path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
function fields(value: unknown, path: string, keys?: readonly string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
    return fail(path, 'expected a plain dictionary')
  const entries: [string, unknown][] = []
  for (const k of Reflect.ownKeys(value)) {
    const p = at(path, String(k)),
      d = Object.getOwnPropertyDescriptor(value, k)
    if (typeof k !== 'string' || !d?.enumerable || !('value' in d))
      return fail(p, 'expected an enumerable data property')
    if (keys && !keys.includes(k)) return fail(p, 'unknown field')
    entries.push([k, d.value])
  }
  return entries
}
function scalar(x: unknown, p: string, min = -3.4028234663852886e38, max = 3.4028234663852886e38) {
  if (typeof x !== 'number' || !Number.isFinite(Math.fround(x)) || x < min || x > max)
    return fail(p, 'expected a finite float32 in [' + min + ', ' + max + ']')
  return Object.is(x, -0) ? 0 : x
}
function tuple(value: unknown, p: string, n: number, min?: number, max?: number) {
  if (!Array.isArray(value) || value.length !== n || Reflect.ownKeys(value).length !== n + 1)
    return fail(p, 'expected ' + n + ' numeric components')
  return Object.freeze(
    Array.from({ length: n }, (_, i) => {
      const d = Object.getOwnPropertyDescriptor(value, i)
      if (!d?.enumerable || !('value' in d)) return fail(p + '/' + i, 'expected a numeric component')
      return scalar(d.value, p + '/' + i, min, max)
    }),
  )
}
function capture(spec: ParameterDefinition, x: unknown, p: string): ParameterValue {
  if (spec.type === 'float') return scalar(x, p, ...spec.range)
  if (spec.type === 'color') return tuple(x, p, 3, 0) as ParameterVector
  return tuple(x, p, 3, ...spec.range) as ParameterVector
}
function declaration(input: unknown, p: string): ParameterDefinition {
  const data = Object.fromEntries(fields(input, p, ['type', 'range', 'unit', 'space', 'default']))
  const { type, unit } = data
  if (type === 'color') {
    for (const key of ['range', 'unit'])
      if (key in data) fail(at(p, key), 'unexpected field for a linear color')
    if (data.space !== 'linear-srgb') return fail(p + '/space', 'expected linear-srgb')
    return Object.freeze({
      type,
      space: 'linear-srgb',
      default: tuple(data.default, p + '/default', 3, 0) as ParameterVector,
    })
  }
  if (type !== 'float' && type !== 'vec3') return fail(p + '/type', 'expected float, vec3 or color')
  if ('space' in data) return fail(p + '/space', 'unexpected color space')
  if (!scalarUnits.includes(unit as ScalarUnit)) return fail(p + '/unit', 'expected a known scalar unit')
  const range = tuple(data.range, p + '/range', 2) as readonly [number, number]
  if (range[1] < range[0]) return fail(p + '/range', 'minimum exceeds maximum')
  const attrs = { unit: unit as ScalarUnit, range }
  if (type === 'float')
    return Object.freeze({ type, ...attrs, default: scalar(data.default, p + '/default', ...range) })
  return Object.freeze({
    type,
    ...attrs,
    default: tuple(data.default, p + '/default', 3, ...range) as ParameterVector,
  })
}
/** Safe for all future updates, including ones made while an effect is suspended. */
export function parameterMismatch(source: ParameterDefinition | undefined, target: ParameterDefinition) {
  if (!source) return 'unknown global parameter'
  if (source.type !== target.type) return 'expected ' + target.type
  if (source.type === 'color' || target.type === 'color') return
  if (source.unit !== target.unit) return 'expected ' + target.unit
  if (source.range[0] < target.range[0] || source.range[1] > target.range[1])
    return 'global range exceeds parameter range'
}

// Idempotent within each generated module. Foreign sources still work through
// the structural contract and are checked before their first use.
const checked = new WeakSet<ParameterSource>()
export class ParameterCollection<const L extends ParameterLayout = ParameterLayout>
  implements ParameterSource
{
  readonly definitions: L
  #current: ParameterSnapshot<L>
  constructor(layout: L, initial?: Partial<ParameterValues<NoInfer<L>>>) {
    const entries = fields(layout, '/globals')
    if (!entries.length) fail('/globals', 'expected at least one declaration')
    this.definitions = Object.freeze(
      Object.fromEntries(
        entries.map(([name, row]) => {
          const path = at('/globals', name)
          if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name) || Object.hasOwn(Object.prototype, name))
            fail(path, 'invalid parameter id')
          return [name, declaration(row, path)]
        }),
      ),
    ) as L
    const values = this.#defaults()
    this.#current = Object.freeze({ version: 0, values })
    if (initial !== undefined) this.update(initial)
    Object.freeze(this)
    if (new.target === ParameterCollection) checked.add(this)
  }
  #defaults() {
    return Object.freeze(
      Object.fromEntries(Object.entries(this.definitions).map(([k, d]) => [k, d.default])),
    ) as ParameterValues<L>
  }
  get version() {
    return this.#current.version
  }
  snapshot() {
    return this.#current
  }
  get<K extends keyof L & string>(name: K): ParameterValues<L>[K] {
    if (!Object.hasOwn(this.definitions, name)) fail(at('/values', name), 'unknown parameter')
    return this.#current.values[name]
  }
  set<K extends keyof L & string>(name: K, value: ParameterValues<L>[NoInfer<K>]) {
    return this.update({ [name]: value } as unknown as Partial<ParameterValues<L>>)
  }
  reset(name?: keyof L & string) {
    if (name === undefined) return this.update(this.#defaults())
    if (!Object.hasOwn(this.definitions, name)) fail(at('/values', name), 'unknown parameter')
    return this.update({ [name]: this.definitions[name].default } as Partial<ParameterValues<L>>)
  }
  /** Copy-on-write. A rejected update publishes no fields and no new version. */
  update(values: Partial<ParameterValues<L>>) {
    const before = this.#current
    let next: Record<string, ParameterValue> | undefined
    for (const [name, raw] of fields(values, '/values')) {
      const path = at('/values', name)
      if (!Object.hasOwn(this.definitions, name)) fail(path, 'unknown parameter')
      const v = capture(this.definitions[name], raw, path),
        old = before.values[name]
      if (v === old || (typeof v !== 'number' && typeof old !== 'number' && v.every((x, i) => x === old[i])))
        continue
      next ??= { ...before.values }
      next[name] = v
    }
    if (next)
      this.#current = Object.freeze({
        version: before.version + 1,
        values: Object.freeze(next) as ParameterValues<L>,
      })
    return this.#current
  }
}

/** Validate the entire publication before writing any uniform or updating a
 * play. A host can supply another package's collection, or its own adapter.
 * Immutable snapshots are checked once and keep their original identity. */
export function checkedParameterSource(source: ParameterSource): ParameterSource {
  if (!source || typeof source.snapshot !== 'function')
    return fail('/globals', 'expected a parameter collection')
  if (checked.has(source)) return source
  const mirror = new ParameterCollection(source.definitions)
  const definitions = mirror.definitions
  const keys = Object.keys(definitions)
  let previous: ParameterSnapshot | undefined
  function snapshot(): ParameterSnapshot {
    const frame = source.snapshot()
    if (previous && previous === frame) return previous
    const version = frame?.version
    if (!Number.isSafeInteger(version) || version < 0) return fail('/globals', 'invalid collection version')
    const raw = frame.values
    if (!raw || typeof raw !== 'object') return fail('/values', 'expected a parameter dictionary')
    for (const name of keys)
      if (!Object.hasOwn(raw, name)) return fail(at('/values', name), 'missing parameter in snapshot')
    // update() checks every data property, vector component and declared range
    // before publishing anything. It also gives mutable third-party inputs a
    // persistent private copy so later writes cannot change a pinned frame.
    const values = mirror.update(raw).values
    const stable =
      Object.isFrozen(frame) &&
      Object.getOwnPropertyDescriptor(frame, 'values')?.value === raw &&
      Object.getOwnPropertyDescriptor(frame, 'version')?.value === version &&
      Object.isFrozen(raw) &&
      keys.every(k => typeof raw[k] === 'number' || Object.isFrozen(raw[k]))
    if (stable) {
      previous = frame
      return previous
    }
    if (previous && previous.version === version && previous.values === values) return previous
    previous = Object.freeze({ version, values })
    return previous
  }
  const adapter = Object.freeze({ definitions, snapshot })
  checked.add(adapter)
  return adapter
}
