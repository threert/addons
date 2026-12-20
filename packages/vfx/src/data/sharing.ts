import { check, child } from '../error.ts'
import type { DataDefinition, FieldBounds, FieldSource, FieldType, FieldView } from './types.ts'
import type { Vec3 } from '../types.ts'
import type { FieldSet } from './fields.ts'
import type { Tables, Messages, DataPlan } from './plan.ts'
import type { DataFrame } from './types.ts'
import { micros } from './values.ts'

/** Table rows are borrowed, so every required column, type and name must agree.
 * Missing fields have a well-defined additive zero, unlike missing table rows. */
export function checkPartData(
  parent: DataDefinition | undefined,
  target: DataDefinition | undefined,
  path: string,
) {
  if (!target) return
  for (const [name, schema] of Object.entries(target.tables ?? {})) {
    const pointer = child(path + '/data/tables', name),
      provided = parent?.tables?.[name]
    check(
      Object.hasOwn(parent?.tables ?? {}, name) && provided,
      pointer,
      'required child table is not declared by the parent',
    )
    check(
      Object.keys(provided).length === Object.keys(schema).length &&
        Object.entries(schema).every(([key, type]) => Object.hasOwn(provided, key) && provided[key] === type),
      pointer,
      'child table columns and types must match',
    )
  }
  for (const [name, type] of Object.entries(target.fields ?? {})) {
    if (!Object.hasOwn(parent?.fields ?? {}, name)) continue
    check(parent!.fields![name] === type, child(path + '/data/fields', name), 'child field type must match')
  }
}

// Only a play can provide this capability. Channels and writable attributes are local.
export const provider = Symbol('VFX data for child plays')
// The renderer borrows these exact immutable inputs, including this frame's retained messages.
export interface AuthoredSnapshot {
  readonly tables: Tables
  readonly channels: Messages
}
export const authoredFrames = new WeakMap<DataFrame, AuthoredSnapshot>()
// Only the renderer's private data plan has reservation limits. The same compiled
// program remains usable by other runtimes and by an unbounded CPU reference.
export const tableLimits = new WeakMap<DataPlan, ReadonlyMap<string, number>>()
interface Shared {
  readonly tables: Tables
  readonly fields: FieldSet
  readonly declared: Readonly<Record<string, FieldType>>
}
export interface DataOwner {
  readonly [provider]: Shared
}
export interface PartData {
  readonly parent: Shared
  readonly startUs: number
}
export function partData(owner: DataOwner | undefined, startUs: number): PartData | undefined {
  return owner && { parent: owner[provider], startUs }
}

/** Look up the parent's current source set when taking a snapshot. Previous frames
 * retain their own views. Delays compose exactly in microseconds, including nested parts. */
export function shareFields(local: FieldSet, names: Shared['declared'], part?: PartData): FieldSet {
  if (!part) return local
  const { parent, startUs } = part
  const shared = new Set(Object.keys(names).filter(key => Object.hasOwn(parent.declared, key)))
  if (!shared.size) return local
  const countFor = (name: string) => (shared.has(name) ? parent.fields : local).countFor(name)
  let previous: FieldSet | undefined,
    captured: readonly FieldSource[] = []
  function sources() {
    const outer = parent.fields,
      items = outer.sources
    if (previous === outer && priorSources === items) return captured
    const next = local.sources.filter(x => !shared.has(x.field))
    for (const source of items) {
      if (!shared.has(source.field)) continue
      const start = micros(source.start ?? 0, '/data/fields') - startUs
      const end = source.end === undefined ? Infinity : micros(source.end, '/data/fields') - startUs
      if (end <= 0) continue
      const dt = Math.max(0, -start) / 1e6
      const position = source.position.map((x, i) => x + (source.velocity?.[i] ?? 0) * dt) as [
        number,
        number,
        number,
      ]
      next.push(
        Object.freeze({
          ...source,
          position: Object.freeze(position),
          start: Math.max(0, start) / 1e6,
          ...(Number.isFinite(end) && { end: end / 1e6 }),
        }),
      )
    }
    previous = outer
    priorSources = items
    return (captured = Object.freeze(next))
  }
  let priorSources: readonly FieldSource[] | undefined
  function at(time: number): FieldView {
    const tick = micros(time, '/time') + startUs
    check(Number.isSafeInteger(tick), '/time', 'child field clock exceeds the microsecond range')
    const outer = parent.fields.at(tick / 1e6),
      inner = local.at(time)
    const view = (key: string) => (shared.has(key) ? outer : inner)
    return Object.freeze({
      select: (key: string, bounds?: FieldBounds) => view(key).select(key, bounds),
      sample: (key: string, p: Vec3) => view(key).sample(key, p),
    })
  }
  return Object.freeze({
    get sources() {
      return sources()
    },
    get count() {
      let n = local.count
      for (const key of shared) n += countFor(key) - local.countFor(key)
      return n
    },
    countFor,
    at,
  })
}
