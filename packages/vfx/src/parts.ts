import { check, child } from './error.ts'
import { checkPartData } from './data/sharing.ts'
import { id, record } from './source.ts'
import { parameterValue, validateValue, validateAnchor } from './validate.ts'
import type { CompiledPart, EffectDefinition, EffectPart, EffectProgram, Parameter, Slot } from './types.ts'

const unit = (p: Parameter): Slot | 'vec3' => (p.type === 'float' ? p.unit : p.type)
function time(value: unknown, path: string) {
  check(
    typeof value === 'number' && value >= 0 && Number.isSafeInteger(Math.round(value * 1e6)),
    path,
    'expected nonnegative seconds',
  )
  return Math.round(value * 1e6)
}

/** Resolve child interfaces at compile time, including every required point
 * and the units and ranges of constants or forwarded parameters. */
export function compilePart(
  key: string,
  rule: EffectPart,
  parent: EffectDefinition,
  resolve: (effect: string, path: string) => EffectProgram,
): CompiledPart {
  const path = child('/parts', key),
    p = (name: string) => child(path, name)
  record(rule, path, [
    'effect',
    'on',
    'start',
    'until',
    'stop',
    'maxTail',
    'origin',
    'bindings',
    'parameters',
    'signals',
  ])
  id(rule.effect, p('effect'))
  const program = resolve(rule.effect, p('effect'))
  const target = program.definition
  checkPartData(parent.data, target.data, p('effect'))
  for (const [name, s] of Object.entries(target.surfaces ?? {}))
    if (s.kind === 'host') {
      check(
        Object.hasOwn(parent.surfaces ?? {}, name),
        child(p('effect') + '/surfaces', name),
        'missing parent surface',
      )
    }
  const signal = (s: unknown, at: string) => {
    id(s, at)
    check(Object.hasOwn(parent.signals ?? {}, s), at, 'unknown signal')
  }
  if ('signals' in rule) {
    record(rule.signals, p('signals'))
    check(Object.keys(rule.signals).length, p('signals'), 'expected at least one signal route')
    for (const [source, destination] of Object.entries(rule.signals)) {
      const at = child(p('signals'), source)
      signal(source, at)
      id(destination, at)
      check(Object.hasOwn(target.signals ?? {}, destination), at, 'child has no such signal')
      const given = parent.signals![source]
      for (const [field, type] of Object.entries(target.signals![destination])) {
        check(
          Object.hasOwn(given, field) && given[field] === type,
          at,
          'child signal requires ' + field + ' of type ' + type,
        )
      }
    }
  }
  if (rule.on !== undefined) signal(rule.on, p('on'))
  const startUs = rule.start === undefined ? 0 : time(rule.start, p('start'))
  check(
    parent.duration === undefined || startUs < Math.round(parent.duration * 1e6),
    p('start'),
    'start must precede the effect deadline',
  )
  check(
    !Number.isFinite(program.durationUs) || Number.isSafeInteger(startUs + program.durationUs),
    p('start'),
    'child deadline exceeds the clock range',
  )
  const until = typeof rule.until === 'string' ? [rule.until] : (rule.until ?? [])
  check(
    Array.isArray(until) && (rule.until === undefined || until.length),
    p('until'),
    'expected one or more closing signals',
  )
  const seen = new Set<string>()
  for (let i = 0; i < until.length; i++) {
    const s = until[i],
      at = typeof rule.until === 'string' ? p('until') : child(p('until'), i)
    signal(s, at)
    check(
      s !== rule.on && !seen.has(s),
      at,
      'closing signals must be distinct from each other and from the opening signal',
    )
    seen.add(s)
  }
  if (rule.stop !== undefined)
    check(rule.stop === 'drain' || rule.stop === 'kill', p('stop'), 'expected kill or drain')
  const maxTailUs = rule.maxTail === undefined ? Infinity : time(rule.maxTail, p('maxTail'))
  check(rule.stop !== 'kill' || maxTailUs === Infinity, p('maxTail'), 'kill has no tail')
  check(
    maxTailUs === Infinity || Number.isSafeInteger(startUs + maxTailUs),
    p('maxTail'),
    'tail exceeds the clock range',
  )
  function connect(value: unknown, type: Slot | 'vec3', at: string, spec?: Parameter) {
    if (typeof value === 'number' || Array.isArray(value)) {
      if (spec) parameterValue(spec, value, at)
      else validateValue(value, type === 'vec3' ? 'point3' : type, at)
      return
    }
    record(value, at)
    if (type === 'vec3') check('param' in value, at, 'expected a vector parameter or literal')
    if (type !== 'vec3' && ('binding' in value || 'path' in value))
      return validateAnchor(
        value,
        type,
        at,
        n => Object.hasOwn(parent.bindings ?? {}, n),
        n => Object.hasOwn(parent.paths ?? {}, n),
      )
    record(value, at, ['param', 'event'])
    check(Object.keys(value).length === 1, at, 'expected one value source')
    if ('event' in value) {
      id(value.event, child(at, 'event'))
      check(
        rule.on && parent.signals?.[rule.on]?.[value.event] === type,
        at,
        'expected a ' + type + ' input on the opening signal',
      )
    } else {
      id(value.param, child(at, 'param'))
      const outer = parent.params?.[value.param]
      check(
        Object.hasOwn(parent.params ?? {}, value.param) && outer && unit(outer) === type,
        at,
        'expected a declared ' + type + ' parameter',
      )
      if (outer.type !== 'color' && spec && spec.type !== 'color') {
        check(outer.unit === spec.unit, at, 'expected ' + spec.unit + ' units')
        check(
          outer.range[0] >= spec.range[0] && outer.range[1] <= spec.range[1],
          at,
          'parent range exceeds child range',
        )
      }
    }
  }
  if (rule.origin !== undefined) connect(rule.origin, 'point3', p('origin'))
  const bindings = rule.bindings ?? {},
    parameters = rule.parameters ?? {}
  if ('bindings' in rule) record(rule.bindings, p('bindings'))
  if ('parameters' in rule) record(rule.parameters, p('parameters'))
  for (const name of Object.keys(bindings)) {
    const at = child(p('bindings'), name)
    check(Object.hasOwn(target.bindings ?? {}, name), at, 'child has no such binding')
    connect(bindings[name], 'point3', at)
  }
  for (const name of Object.keys(target.bindings ?? {})) {
    check(Object.hasOwn(bindings, name), child(p('bindings'), name), 'required child binding is missing')
  }
  for (const [name, value] of Object.entries(parameters)) {
    const at = child(p('parameters'), name)
    check(Object.hasOwn(target.params ?? {}, name), at, 'child has no such parameter')
    const spec = target.params![name]
    connect(value, unit(spec), at, spec)
  }
  return { key, rule, program, until, startUs, maxTailUs }
}
