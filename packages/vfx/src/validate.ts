import { scalarUnits, type ScalarUnit } from './material-types.ts'
import { check, child, fail } from './error.ts'
import { validatePath } from './spatial/validate.ts'
import { validateBeam } from './spatial/beam.ts'
import { emitterDuration } from './trail.ts'
import { id, record, type Dict } from './source.ts'
import { validateEmitter, validateLight } from './profiles.ts'
import type { EffectDefinition, Layer, Parameter, Resources, Slot, Value } from './types.ts'

const appearance = { tint: 'color', gain: 'ratio' } as const
const placed = { ...appearance, position: 'point3' } as const
const endpoints = { ...appearance, from: 'point3', to: 'point3', width: 'm' } as const
const ports: Record<Layer['type'], Record<string, Slot>> = {
  emitter: { ...placed, direction: 'direction3' },
  light: placed,
  mesh: { ...placed, scale: 'ratio', focus: 'ratio' },
  ribbon: endpoints,
  arc: { ...endpoints, forks: 'ratio', progress: 'ratio', heat: 'ratio' },
}

function finite(v: unknown, p: string): asserts v is number {
  check(typeof v === 'number' && Number.isFinite(v), p, 'expected a finite number')
}
function micros(v: unknown, p: string, positive = false) {
  finite(v, p)
  const t = Math.round(v * 1e6)
  check(v >= 0 && Number.isSafeInteger(t), p, 'expected non-negative seconds in the safe microsecond range')
  if (positive) check(t > 0, p, 'time must round to at least one microsecond')
  return t
}
function scalarUnit(value: unknown): value is ScalarUnit {
  return typeof value === 'string' && scalarUnits.some(x => x === value)
}
function slot(v: unknown, p: string): asserts v is Slot {
  check(scalarUnit(v) || v === 'point3' || v === 'direction3' || v === 'color', p, 'unknown value type')
}

export function validateValue(v: unknown, type: Slot, path: string): asserts v is Value {
  slot(type, path)
  if (scalarUnit(type)) return finite(v, path)
  check(Array.isArray(v) && v.length === 3, path, 'expected three components')
  for (let i = 0; i < 3; i++) {
    finite(v[i], child(path, i))
    if (type === 'color') check(v[i] >= 0, child(path, i), 'expected a non-negative color component')
  }
  if (type === 'direction3') check(Math.abs(Math.hypot(...v) - 1) < 1e-5, path, 'expected a unit direction')
}

export function parameterValue(spec: Parameter, v: unknown, path: string): Value {
  validateValue(v, spec.type === 'float' ? spec.unit : spec.type === 'vec3' ? 'point3' : 'color', path)
  if (typeof v === 'number') check(Number.isFinite(Math.fround(v)), path, 'expected a finite float32')
  else
    for (let i = 0; i < 3; i++) {
      check(Number.isFinite(Math.fround(v[i])), child(path, i), 'expected a finite float32')
      if (spec.type === 'vec3')
        check(v[i] >= spec.range[0] && v[i] <= spec.range[1], child(path, i), 'outside parameter range')
    }
  if (typeof v !== 'number') return Object.freeze([v[0], v[1], v[2]] as const)
  check(spec.type === 'float' && v >= spec.range[0] && v <= spec.range[1], path, 'outside parameter range')
  return v
}

function entries(value: unknown, p: string) {
  record(value, p)
  const list = Object.entries(value)
  for (const [name] of list) id(name, child(p, name))
  return list
}

export function validateParameters(data: Dict) {
  const params = new Map<string, Slot | 'vec3'>()
  for (const [name, s] of entries('params' in data ? data.params : {}, '/params')) {
    const p = child('/params', name)
    record(s, p)
    check(s.read === 'live' || s.read === 'once', p + '/read', 'expected live or once')
    if ('global' in s) {
      id(s.global, p + '/global')
      check(!Object.hasOwn(Object.prototype, s.global), p + '/global', 'reserved name')
    }
    if (s.type === 'float' || s.type === 'vec3') {
      record(s, p, ['type', 'read', 'unit', 'range', 'default', 'global'])
      check(scalarUnit(s.unit), p + '/unit', 'expected a known scalar unit')
      const r = s.range
      check(Array.isArray(r) && r.length === 2, p + '/range', 'expected [min,max]')
      finite(r[0], p + '/range/0')
      finite(r[1], p + '/range/1')
      check(r[0] <= r[1], p + '/range', 'range minimum exceeds maximum')
      check(
        r[0] >= -3.4028234663852886e38 && r[1] <= 3.4028234663852886e38,
        p + '/range',
        'range exceeds float32',
      )
      params.set(name, s.type === 'vec3' ? 'vec3' : s.unit)
    } else {
      check(s.type === 'color', p + '/type', 'expected float, vec3 or color')
      record(s, p, ['type', 'read', 'space', 'default', 'global'])
      check(s.space === 'linear-srgb', p + '/space', 'expected linear-srgb')
      params.set(name, 'color')
    }
    parameterValue(s as Parameter, s.default, p + '/default')
  }
  return params
}

function declarations(data: Dict) {
  const params = validateParameters(data),
    bindings = new Set<string>()
  const signals = new Map<string, Map<string, Slot>>()
  for (const [name, b] of entries('bindings' in data ? data.bindings : {}, '/bindings')) {
    const p = child('/bindings', name)
    record(b, p, ['type', 'space', 'missing'])
    check(b.type === 'point3', p + '/type', 'expected point3')
    check(b.space === 'world', p + '/space', 'expected world')
    check(
      b.missing === 'kill' || b.missing === 'drain' || b.missing === 'freeze',
      p + '/missing',
      'expected kill, drain or freeze',
    )
    bindings.add(name)
  }
  for (const [name, s] of entries('signals' in data ? data.signals : {}, '/signals')) {
    const p = child('/signals', name),
      fields = new Map<string, Slot>()
    for (const [k, type] of entries(s, p)) {
      slot(type, child(p, k))
      fields.set(k, type)
    }
    signals.set(name, fields)
  }
  const paths = new Set<string>()
  for (const [name, spec] of entries('paths' in data ? data.paths : {}, '/paths')) {
    validatePath(spec, child('/paths', name), bindings)
    paths.add(name)
  }
  return { params, bindings, signals, paths, surfaces: data.surfaces }
}
type Names = ReturnType<typeof declarations>
type EventInput = { field: string; type: Slot; path: string }

export function validateAnchor(
  v: Dict,
  type: Slot,
  p: string,
  hasBinding: (name: string) => boolean,
  hasPath: (name: string) => boolean,
) {
  check(
    !('param' in v || 'event' in v || 'linear' in v || ('binding' in v && 'path' in v)),
    p,
    'choose exactly one input source',
  )
  if ('binding' in v) {
    record(v, p, ['binding', 'offset'])
    id(v.binding, p + '/binding')
    check(type === 'point3' && hasBinding(v.binding), p, 'expected a declared point binding')
  } else {
    record(v, p, ['path', 'at', 'offset'])
    id(v.path, p + '/path')
    check(type === 'point3' && hasPath(v.path), p + '/path', 'expected a declared path')
    finite(v.at, p + '/at')
    check(v.at >= 0 && v.at <= 1, p + '/at', 'expected a path fraction in [0,1]')
  }
  if ('offset' in v) validateValue(v.offset, 'point3', p + '/offset')
}

function input(v: unknown, type: Slot, p: string, names: Names, events: EventInput[]) {
  if (typeof v === 'number' || Array.isArray(v)) return validateValue(v, type, p)
  record(v, p)
  if ('path' in v || 'binding' in v)
    return validateAnchor(
      v,
      type,
      p,
      n => names.bindings.has(n),
      n => names.paths.has(n),
    )
  record(v, p, ['param', 'event', 'linear'])
  check(Object.keys(v).length === 1, p, 'choose exactly one input source')
  if ('param' in v) {
    id(v.param, p + '/param')
    check(names.params.get(v.param) === type, p, 'expected a declared ' + type + ' parameter')
  } else if ('event' in v) {
    id(v.event, p + '/event')
    events.push({ field: v.event, type, path: p })
  } else {
    const keys = v.linear,
      at = p + '/linear'
    check(type === 'm' || type === 'ratio', at, 'linear curves require a scalar input')
    check(Array.isArray(keys) && keys.length >= 2, at, 'expected at least two keys')
    let last = -1
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i],
        key = child(at, i)
      check(Array.isArray(k) && k.length === 2, key, 'expected [time,value]')
      const t = micros(k[0], key + '/0')
      check(t > last, key + '/0', 'key times must increase at microsecond precision')
      finite(k[1], key + '/1')
      last = t
    }
  }
}

function layer(v: unknown, p: string, names: Names, resources: Resources) {
  record(v, p, ['type', 'inputs', 'settings', 'simulation'])
  check(!('simulation' in v) || v.type === 'emitter', p + '/simulation', 'simulation requires an emitter')
  const s = v.settings,
    at = p + '/settings'
  let life = 0
  switch (v.type) {
    case 'emitter':
      validateEmitter(s, at, resources)
      life = micros(emitterDuration(s), at + '/lifetime', true)
      break
    case 'light':
      validateLight(s, at)
      break
    case 'ribbon':
      if ('settings' in v) validateBeam(s, at, names.paths, resources)
      break
    case 'arc':
      if ('settings' in v) {
        record(s, at, ['shape', 'links', 'surface'])
        if ('shape' in s)
          check(s.shape === 'wire' || s.shape === 'column', at + '/shape', 'expected wire or column')
        if ('links' in s) check(typeof s.links === 'boolean', at + '/links', 'expected a boolean')
      }
      break
    case 'mesh':
      if ('settings' in v) {
        record(s, at, ['shape', 'offset', 'surface'])
        if ('shape' in s)
          check(
            s.shape === 'orb' || s.shape === 'ring' || s.shape === 'reticle',
            at + '/shape',
            'unknown mesh shape',
          )
        if ('offset' in s) validateValue(s.offset, 'point3', at + '/offset')
      }
      break
    default:
      fail(p + '/type', 'unknown layer type')
  }
  if ((v.type === 'mesh' || v.type === 'arc') && s && typeof s === 'object' && 'surface' in s) {
    id(s.surface, at + '/surface')
    check(Object.hasOwn(names.surfaces ?? {}, s.surface), at + '/surface', 'unknown surface')
    const shape = 'shape' in s ? s.shape : undefined
    check(
      v.type === 'mesh' ? shape === 'ring' || shape === 'reticle' : shape !== 'column',
      at + '/surface',
      'surface projection requires a ring, reticle or wire',
    )
  }
  const spec: Record<string, Slot> =
    v.type === 'ribbon' && 'settings' in v ? { ...appearance, width: 'm', progress: 'ratio' } : ports[v.type]
  const values = 'inputs' in v ? v.inputs : {},
    events: EventInput[] = []
  record(values, p + '/inputs', Object.keys(spec))
  for (const [key, type] of Object.entries(spec)) {
    const target = child(p + '/inputs', key)
    if (Object.hasOwn(values, key)) input(values[key], type, target, names, events)
    else if (key === 'from' || key === 'to' || (v.type === 'ribbon' && key === 'width'))
      fail(target, 'required input')
  }
  return { type: v.type, life, events }
}

function timing(t: Dict, p: string, deadline: number, life: number) {
  const start = 'start' in t ? micros(t.start, p + '/start') : 0
  check(start < deadline, p + '/start', 'start must precede the effect deadline')
  check(!('duration' in t && 'until' in t), p, 'choose duration or until')
  const span = 'duration' in t ? micros(t.duration, p + '/duration', true) : Infinity
  if (span < Infinity)
    check(Number.isSafeInteger(start + span), p + '/duration', 'track end exceeds the clock range')
  if (t.kind === 'window') {
    const tail = 'tail' in t ? micros(t.tail, p + '/tail') : 0
    check(
      Number.isSafeInteger(start + (span === Infinity ? 0 : span) + tail),
      p + '/tail',
      'tail exceeds the clock range',
    )
    return
  }
  check(
    typeof t.count === 'number' && Number.isSafeInteger(t.count) && t.count > 0,
    p + '/count',
    'expected a positive integer',
  )
  let last = start
  if (!('every' in t)) {
    if ('duration' in t) fail(p + '/duration', 'duration requires a repeating burst')
    if ('until' in t) fail(p + '/until', 'until requires a repeating burst')
  } else {
    const period = micros(t.every, p + '/every', true)
    const length = Math.min(span, deadline - start)
    // The release tick itself never emits.
    if (length < Infinity) last += Math.floor((length - 1) / period) * period
  }
  check(Number.isSafeInteger(last + life), p + '/start', 'burst lifetime exceeds the clock range')
}

export function validate(data: unknown, resources: Resources): asserts data is EffectDefinition {
  record(data, '', [
    'id',
    'duration',
    'params',
    'bindings',
    'signals',
    'layers',
    'timeline',
    'parts',
    'finish',
    'data',
    'paths',
    'behaviors',
    'surfaces',
  ])
  if ('finish' in data)
    check(data.finish === 'idle' || data.finish === 'manual', '/finish', 'expected idle or manual')
  const composed = 'parts' in data
  if (composed) check(entries(data.parts, '/parts').length, '/parts', 'expected at least one part')
  id(data.id, '/id')
  const deadline = 'duration' in data ? micros(data.duration, '/duration', true) : Infinity
  const names = declarations(data)
  const layers = new Map<string, ReturnType<typeof layer>>()
  for (const [name, v] of entries(composed && !('layers' in data) ? {} : data.layers, '/layers'))
    layers.set(name, layer(v, child('/layers', name), names, resources))
  check(composed || layers.size, '/layers', 'expected at least one layer')
  const unused = new Set(layers.keys())
  const tracks = entries(composed && !('timeline' in data) ? {} : data.timeline, '/timeline')
  check((composed && !layers.size) || tracks.length, '/timeline', 'expected at least one track')
  for (const [name, t] of tracks) {
    const p = child('/timeline', name)
    record(t, p)
    check(t.kind === 'burst' || t.kind === 'window', p + '/kind', 'expected burst or window')
    id(t.layer, p + '/layer')
    const target = layers.get(t.layer)
    check(target, p + '/layer', 'unknown layer')
    const kind = target.type === 'emitter' ? 'burst' : 'window'
    check(t.kind === kind, p + '/kind', target.type + ' requires a ' + kind + ' track')
    record(
      t,
      p,
      t.kind === 'burst'
        ? ['kind', 'layer', 'on', 'start', 'count', 'every', 'duration', 'until']
        : ['kind', 'layer', 'on', 'start', 'duration', 'until', 'tail'],
    )
    for (const k of ['on', 'until'])
      if (k in t) {
        id(t[k], child(p, k))
        check(names.signals.has(t[k]), child(p, k), 'unknown signal')
      }
    if ('until' in t) check(t.until !== t.on, p + '/until', 'a track cannot close on its opening signal')
    // A layer can be reused by tracks with different opening signals.
    for (const ref of target.events) {
      check(typeof t.on === 'string', p + '/on', 'event input requires an opening signal')
      check(
        names.signals.get(t.on)?.get(ref.field) === ref.type,
        p + '/on',
        ref.path + ' requires ' + ref.field + ' of type ' + ref.type + ' on signal ' + t.on,
      )
    }
    timing(t, p, deadline, target.life)
    unused.delete(t.layer)
  }
  for (const name of unused) fail(child('/layers', name), 'unreferenced layer')
}
