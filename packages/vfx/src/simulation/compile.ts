import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import { check, child, fail } from '../error.ts'
import { freeze, id, record } from '../source.ts'
import { planSimulationStages } from '../stages/index.ts'
import { dict, name, scalar, vector } from '../data/values.ts'
import type { EffectDefinition } from '../types.ts'
import type { Behavior, EmitterSimulation, SimulationLayer, SimulationPlan } from './types.ts'

function ratio(v: unknown, p: string) {
  scalar(v, p)
  check(v >= 0 && v <= 1, p, 'expected a number in [0,1]')
}
function flag(v: unknown, p: string) {
  check(typeof v === 'boolean', p, 'expected a boolean')
}
function reference(key: unknown, entries: unknown, p: string, what: string) {
  id(key, p)
  check(Object.hasOwn(entries ?? {}, key), p, 'expected a declared ' + what)
}

function behavior(x: unknown, p: string, d: EffectDefinition): asserts x is Behavior {
  record(x, p)
  switch (x.kind) {
    case 'gravity':
    case 'force':
      record(x, p, ['kind', 'value'])
      vector(x.value, p + '/value')
      break
    case 'attract': {
      record(x, p, ['kind', 'target', 'strength', 'radius'])
      const q = p + '/target'
      if (Array.isArray(x.target)) vector(x.target, q)
      else {
        record(x.target, q, ['binding'])
        reference(x.target.binding, d.bindings, q + '/binding', 'binding')
      }
      scalar(x.strength, p + '/strength')
      if ('radius' in x) {
        scalar(x.radius, p + '/radius')
        check(x.radius > 0, p + '/radius', 'expected a positive radius')
      }
      break
    }
    case 'drag':
      record(x, p, ['kind', 'rate'])
      scalar(x.rate, p + '/rate')
      check(x.rate >= 0, p + '/rate', 'expected a nonnegative drag rate')
      break
    case 'field':
      record(x, p, ['kind', 'field', 'scale'])
      name(x.field, p + '/field')
      check(d.data?.fields?.[x.field] === 'vec3', p + '/field', 'expected a declared vec3 field')
      if ('scale' in x) scalar(x.scale, p + '/scale')
      break
    default:
      fail(p + '/kind', 'expected gravity, force, attract, drag or field')
  }
}

function configuration(x: EmitterSimulation, p: string, d: EffectDefinition, signals: Set<string>) {
  function signal(key: string, pointer: string) {
    reference(key, d.signals, pointer, 'particle signal')
    const schema = d.signals![key]
    check(
      Object.keys(schema).length === 2 && schema.point === 'point3' && schema.normal === 'direction3',
      pointer,
      'expected exactly point: point3 and normal: direction3',
    )
    signals.add(key)
  }
  record(x as unknown, p, ['hz', 'behaviors', 'path', 'spawn', 'contact', 'onBirth', 'onDeath', 'stages'])
  if (x.hz !== undefined) {
    check(
      Number.isInteger(x.hz) && x.hz >= 1 && x.hz <= 1000,
      p + '/hz',
      'expected an integer frequency from 1 to 1000 Hz',
    )
  }
  if (x.behaviors !== undefined)
    check(Array.isArray(x.behaviors), p + '/behaviors', 'expected a behavior list')
  if (x.onBirth !== undefined) signal(x.onBirth, p + '/onBirth')
  if (x.onDeath !== undefined) signal(x.onDeath, p + '/onDeath')
  if (x.path !== undefined) {
    const q = p + '/path',
      a = x.path
    record(a as unknown, q, ['id', 'mode', 'from', 'to', 'spread', 'offset', 'align', 'stretchX'])
    reference(a.id, d.paths, q + '/id', 'path')
    if ('mode' in a)
      check(
        a.mode === 'travel' || a.mode === 'fixed' || a.mode === 'distribute',
        q + '/mode',
        'expected travel, fixed or distribute',
      )
    if ('from' in a) ratio(a.from, q + '/from')
    if ('to' in a) ratio(a.to, q + '/to')
    if ('spread' in a) ratio(a.spread, q + '/spread')
    if ('stretchX' in a) {
      scalar(a.stretchX, q + '/stretchX')
      check(a.stretchX >= 0, q + '/stretchX', 'expected a nonnegative X multiplier')
    }
    if ('offset' in a) vector(a.offset, q + '/offset')
    if ('align' in a) flag(a.align, q + '/align')
  }
  if (x.spawn !== undefined) {
    const q = p + '/spawn',
      a = x.spawn
    check(!x.path, q, 'choose either surface spawn or path motion')
    record(a as unknown, q, ['surface', 'normalSpeed', 'offset', 'align'])
    reference(a.surface, d.surfaces, q + '/surface', 'surface')
    if ('normalSpeed' in a) scalar(a.normalSpeed, q + '/normalSpeed')
    if ('offset' in a) scalar(a.offset, q + '/offset')
    if ('align' in a) flag(a.align, q + '/align')
  }
  if (x.contact !== undefined) {
    const q = p + '/contact',
      a = x.contact
    record(a as unknown, q, [
      'surface',
      'response',
      'friction',
      'restitution',
      'once',
      'signal',
      'continuous',
      'maxSurfaceSpeed',
    ])
    reference(a.surface, d.surfaces, q + '/surface', 'surface')
    if ('continuous' in a) flag(a.continuous, q + '/continuous')
    if (a.continuous) {
      const surface = d.surfaces![a.surface]
      check(
        surface.kind === 'host' && surface.dynamic,
        q + '/surface',
        'expected a dynamic host surface for continuous contact',
      )
    }
    if ('maxSurfaceSpeed' in a) {
      scalar(a.maxSurfaceSpeed, q + '/maxSurfaceSpeed')
      check(
        a.continuous && a.maxSurfaceSpeed > 0,
        q + '/maxSurfaceSpeed',
        'expected a positive speed with continuous contact',
      )
    }
    check(
      ['bounce', 'rest', 'slide', 'kill'].includes(a.response),
      q + '/response',
      'expected bounce, slide, rest or kill',
    )
    if ('friction' in a) ratio(a.friction, q + '/friction')
    if ('restitution' in a) ratio(a.restitution, q + '/restitution')
    if ('once' in a) flag(a.once, q + '/once')
    if (a.signal !== undefined) signal(a.signal, q + '/signal')
  }
}

/** Layer and signal nodes keep dense fan-out linear in the number of rules.
 * Iterative traversal avoids using the host call stack for deep effect graphs. */
function checkRoutes(d: EffectDefinition, layers: Record<string, SimulationLayer>, signals: Set<string>) {
  interface Node {
    state: 0 | 1 | 2
    edges: { target: Node; via?: string }[]
  }
  const node = (): Node => ({ state: 0, edges: [] })
  const emitters = dict<Node>(),
    routes = dict<Node>()
  for (const key of signals) routes[key] = node()
  for (const [key, layer] of Object.entries(layers)) {
    const source = (emitters[key] = node())
    for (const name of [layer.onBirth, layer.contact?.signal, layer.onDeath]) {
      if (name) source.edges.push({ target: routes[name] })
    }
  }
  for (const [key, rule] of Object.entries(d.timeline ?? {})) {
    const p = child('/timeline', key)
    if (rule.on && routes[rule.on] && emitters[rule.layer]) {
      routes[rule.on].edges.push({ target: emitters[rule.layer], via: p + '/on' })
    }
    if (rule.until) {
      check(!signals.has(rule.until), p + '/until', 'particle signals cannot close tracks')
      check(
        !rule.on || !signals.has(rule.on),
        p + '/until',
        'a particle occurrence cannot wait for a paired host event',
      )
    }
  }
  for (const [key, part] of Object.entries(d.parts ?? {})) {
    record(part as unknown, child('/parts', key))
    const ends = typeof part.until === 'string' ? [part.until] : Array.isArray(part.until) ? part.until : []
    for (const end of ends)
      check(!signals.has(end), child('/parts', key) + '/until', 'particle signals cannot close parts')
    if (ends.length && part.on)
      check(
        !signals.has(part.on),
        child('/parts', key) + '/until',
        'a particle occurrence cannot wait for a paired host event',
      )
  }
  for (const start of Object.values(emitters)) {
    if (start.state) continue
    start.state = 1
    const stack: { current: Node; index: number; via?: string }[] = [{ current: start, index: 0 }]
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const next = frame.current.edges[frame.index++]
      if (!next) {
        frame.current.state = 2
        stack.pop()
        continue
      }
      if (next.target.state === 1) fail(next.via ?? frame.via ?? '/timeline', 'cyclic particle signal route')
      if (next.target.state === 2) continue
      next.target.state = 1
      stack.push({ current: next.target, index: 0, via: next.via })
    }
  }
}

/** Resolve reusable blocks once. Play state never lives on these shared plans. */
export function compileSimulation(d: EffectDefinition): SimulationPlan | undefined {
  const blocks = dict<readonly Behavior[]>(),
    layers = dict<SimulationLayer>()
  const fields = new Set<string>(),
    signals = new Set<string>()
  if (d.behaviors !== undefined) {
    record(d.behaviors, '/behaviors')
    for (const [key, value] of Object.entries(d.behaviors)) {
      const p = child('/behaviors', key)
      id(key, p)
      const list = Array.isArray(value) ? value : [value]
      check(list.length > 0 && list.length <= 64, p, 'expected 1 to 64 behaviors')
      for (let i = 0; i < list.length; i++) behavior(list[i], Array.isArray(value) ? child(p, i) : p, d)
      blocks[key] = list
    }
  }
  for (const [key, layer] of Object.entries(d.layers ?? {})) {
    if (!('simulation' in layer) || layer.simulation === undefined) continue
    const p = child('/layers', key) + '/simulation'
    check(layer.type === 'emitter', p, 'simulation requires an emitter')
    const x = layer.simulation
    configuration(x, p, d, signals)
    const behaviors: Behavior[] = []
    for (const [i, entry] of (x.behaviors ?? []).entries()) {
      const q = child(p + '/behaviors', i)
      if (typeof entry === 'string') {
        reference(entry, blocks, q, 'behavior')
        behaviors.push(...blocks[entry])
      } else {
        behavior(entry, q, d)
        behaviors.push(entry)
      }
      check(behaviors.length <= 64, q, 'at most 64 expanded behaviors per emitter')
    }
    for (const b of behaviors) if (b.kind === 'field') fields.add(b.field)
    const stagePlan = x.stages === undefined ? undefined : planSimulationStages(x.stages, p + '/stages')
    layers[key] = { ...x, hz: x.hz ?? DEFAULT_SIMULATION_HZ, behaviors, ...(stagePlan && { stagePlan }) }
  }
  if (!Object.keys(layers).length) return undefined
  checkRoutes(d, layers, signals)
  return freeze({ layers, fields: [...fields].sort(), signals: [...signals].sort() })
}
