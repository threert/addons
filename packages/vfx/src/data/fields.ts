import { check, child } from '../error.ts'
import { record } from '../source.ts'
import { dict, micros, name, point, scalar, typed, vec, vector } from './values.ts'
import type { Value, Vec3 } from '../types.ts'
import type { FieldBounds, FieldRow, FieldSource, FieldType, FieldView } from './types.ts'

type Layout = Readonly<Record<string, FieldType>>
const zero = vec(0, 0, 0)
interface Volume extends FieldRow {
  field: string
  velocity: Vec3
  start: number
  end: number
}

// Keep a conservative margin for the same receiver positions rounded to f32 by a GPU.
function intersects(row: FieldRow, b: FieldBounds) {
  let squared = 0,
    scale = row.radius
  for (let k = 0; k < 3; k++) {
    const x = row.center[k]
    const d = Math.max(b.min[k] - x, x - b.max[k], 0)
    squared += d * d
    scale = Math.max(scale, Math.abs(x), Math.abs(b.min[k]), Math.abs(b.max[k]))
  }
  return squared <= (row.radius + scale * 2 ** -20) ** 2
}

function volume(input: unknown, layout: Layout, path: string): Volume {
  record(input, path, ['field', 'id', 'position', 'radius', 'value', 'velocity', 'start', 'end'])
  name(input.field, path + '/field')
  check(Object.hasOwn(layout, input.field), path + '/field', 'unknown field')
  name(input.id, path + '/id')
  const center = point(input.position, path + '/position')
  const velocity = 'velocity' in input ? point(input.velocity, path + '/velocity') : zero
  const start = 'start' in input ? micros(input.start, path + '/start') : 0
  const end = 'end' in input ? micros(input.end, path + '/end') : Infinity
  check(end > start, path + '/end', 'end must follow start')
  scalar(input.radius, path + '/radius')
  check(Math.fround(input.radius) > 0, path + '/radius', 'expected a positive radius')
  const value = typed(input.value, layout[input.field], path + '/value')
  return { field: input.field, id: input.id, center, velocity, start, end, radius: input.radius, value }
}

export interface FieldSet {
  readonly count: number
  /** Validated immutable source data, before sampling a specific instant. */
  readonly sources: readonly FieldSource[]
  countFor(name: string): number
  at(time: number): FieldView
}

/** Immutable, world-space sources. Time in seconds, position and radius in metres. */
export function createFields(layout: Layout, sources: readonly FieldSource[]): FieldSet {
  const fields = dict<FieldType>(),
    volumes: Volume[] = []
  record(layout, '/data/fields')
  for (const [key, type] of Object.entries(layout)) {
    const path = child('/data/fields', key)
    name(key, path)
    check(type === 'float' || type === 'vec3', path, 'expected a float or vec3 field')
    fields[key] = type
  }
  check(Array.isArray(sources), '/data/fields', 'expected a list of field sources')
  const ids = new Set<string>(),
    counts = dict<number>()
  for (let i = 0; i < sources.length; i++) {
    const path = child('/data/fields', i)
    const v = volume(sources[i], fields, path)
    const key = JSON.stringify([v.field, v.id])
    check(!ids.has(key), path + '/id', 'duplicate source in field')
    ids.add(key)
    counts[v.field] = (counts[v.field] ?? 0) + 1
    volumes.push(v)
  }
  let cached: { tick: number; view: FieldView } | undefined
  function at(time: number): FieldView {
    const now = micros(time, '/time'),
      byName = dict<FieldRow[]>()
    if (cached?.tick === now) return cached.view
    for (const key of Object.keys(fields)) byName[key] = []
    for (const v of volumes) {
      if (now < v.start || now >= v.end) continue
      const dt = (now - v.start) / 1e6,
        c = v.center,
        d = v.velocity
      const center = d === zero ? c : vec(c[0] + d[0] * dt, c[1] + d[1] * dt, c[2] + d[2] * dt)
      vector(center, child('/data/fields', v.field))
      byName[v.field].push(Object.freeze({ id: v.id, center, radius: v.radius, value: v.value }))
    }
    for (const rows of Object.values(byName)) Object.freeze(rows)

    function select(key: string, bounds?: FieldBounds): readonly FieldRow[] {
      const list = byName[key]
      if (!list) check(false, child('/data/fields', key), 'unknown field')
      if (bounds === undefined) return list
      record(bounds, '/bounds', ['min', 'max'])
      vector(bounds.min, '/bounds/min')
      vector(bounds.max, '/bounds/max')
      for (let i = 0; i < 3; i++)
        check(bounds.min[i] <= bounds.max[i], child('/bounds/max', i), 'inverted bounds')
      return Object.freeze(list.filter(v => intersects(v, bounds)))
    }
    function sample(key: string, position: Vec3): Value {
      vector(position, '/position')
      let x = 0,
        y = 0,
        z = 0
      for (const { center, radius, value } of select(key)) {
        const dx = position[0] - center[0],
          dy = position[1] - center[1],
          dz = position[2] - center[2]
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 >= radius * radius) continue
        const weight = 1 - Math.sqrt(d2) / radius
        if (typeof value === 'number') x += weight * value
        else {
          x += weight * value[0]
          y += weight * value[1]
          z += weight * value[2]
        }
      }
      if (fields[key] === 'float') {
        if (!Number.isFinite(Math.fround(x)))
          check(false, child('/data/fields', key), 'field sum exceeds float range')
        return x
      }
      const v = vec(x, y, z)
      vector(v, '/field')
      return v
    }
    const view = Object.freeze({ select, sample })
    cached = { tick: now, view }
    return view
  }
  const captured = Object.freeze(
    volumes.map(({ field, id, center, radius, value, velocity, start, end }) =>
      Object.freeze({
        field,
        id,
        position: center,
        radius,
        value,
        velocity,
        start: start / 1e6,
        ...(Number.isFinite(end) && { end: end / 1e6 }),
      }),
    ),
  )
  return Object.freeze({
    count: volumes.length,
    sources: captured,
    countFor: (key: string) => counts[key] ?? 0,
    at,
  })
}
