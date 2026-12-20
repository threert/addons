import { outputPath, outputsOf } from '../renderers/index.ts'
import { check, child } from '../error.ts'
import { freeze, id, record } from '../source.ts'
import type { EffectDefinition, Resources } from '../types.ts'
import type { Assignment, DataPlan, EmitterPlan, MaterialReader, Reader } from './plan.ts'
import type {
  Channel,
  DataAccess,
  DataReadScope,
  DataShape,
  DataType,
  EmitterData,
  FieldType,
  MaterialDataBindings,
  ParticlePort,
} from './types.ts'
import { channelDefinition, dict, name, shape, typeOf } from './values.ts'
import { link, readScope, readSource, type Scope } from './reads.ts'
import { declareModules, expand, list, type Modules } from './modules.ts'

const ports = { gain: 'float', size: 'float', offset: 'vec3', tint: 'vec3' } as const

function fieldRegistry(resources: Resources) {
  const registry = resources?.fields ?? []
  check(Array.isArray(registry), '/data/fields', 'expected a field registry')
  const fields = new Map<string, FieldType>()
  for (const [i, field] of registry.entries()) {
    name(field?.id, child('/data/fields', i))
    const path = child('/data/fields', field.id)
    check(!fields.has(field.id), path, 'duplicate field in registry')
    check(field.type === 'float' || field.type === 'vec3', path, 'invalid field type in registry')
    fields.set(field.id, field.type)
  }
  return fields
}

/** Supply local field declarations to existing material-port checks without mutating caller resources. */
export function withDataFields(raw: unknown, resources: Resources): Resources {
  record(raw, '')
  if (!('data' in raw)) return resources
  record(raw.data, '/data', ['fields', 'channels', 'tables', 'emitters', 'modules'])
  if (!('fields' in raw.data)) return resources
  const local = raw.data.fields
  record(local, '/data/fields')
  const known = fieldRegistry(resources)
  for (const [key, type] of Object.entries(local)) {
    const path = child('/data/fields', key)
    name(key, path)
    check(type === 'float' || type === 'vec3', path, 'expected float or vec3')
    const prior = known.get(key)
    check(!prior || prior === type, path, 'field type conflicts with the resource registry')
    if (!prior) known.set(key, type)
  }
  return { ...resources, fields: Array.from(known, ([id, type]) => ({ id, type })) }
}

function linkAttributes(raw: unknown, path: string, scope: Scope, use: unknown, modules: Modules) {
  const { entries, instances } = expand(raw, path, use, modules)
  const local = new Set(entries.map(([key]) => key))
  for (const [key, value, p] of entries) {
    check(!Object.hasOwn(scope.attributes, key), p, 'duplicate particle attribute ' + key)
    record(value, p, ['type', 'init', 'update'])
    typeOf(value.type, p + '/type')
    scope.attributes[key] = value.type
  }
  // Init reads may refer to later declarations. Updates always read a snapshot
  // of all previous values, so update cycles have well-defined simultaneous semantics.
  const init: Assignment[] = [],
    update: Assignment[] = []
  const pending = new Map<string, { write: Assignment; reads: DataAccess[]; count: number }>()
  const dependents = new Map<string, string[]>()
  for (const [key, value, p, instance] of entries) {
    const type = scope.attributes[key]
    record(value, p)
    for (const phase of ['init', 'update'] as const) {
      if (phase === 'update' && !('update' in value)) continue
      const pointer = child(p, phase)
      const from = scope.accesses.length
      const read = link(scope, phase, value[phase], type, pointer, instance)
      const write = { name: key, type, path: pointer, read }
      if (phase === 'init') {
        const reads = scope.accesses.slice(from).filter(a => a.kind === 'attribute' && local.has(a.name))
        pending.set(key, { write, reads, count: reads.length })
        for (const a of reads) {
          const targets = dependents.get(a.name) ?? []
          targets.push(key)
          dependents.set(a.name, targets)
        }
      } else update.push(write)
      scope.accesses.push({
        name: key,
        type,
        pointer,
        phase,
        kind: 'attribute',
        lifetime: 'particle',
        mode: 'write',
      })
    }
  }
  for (const instance of instances)
    for (const arg of Object.values(instance.args)) {
      check(arg.used, arg.declared, 'module parameter has no reader')
    }
  const ready = [...pending].filter(([, node]) => !node.count).map(([key]) => key)
  for (let i = 0; i < ready.length; i++) {
    const key = ready[i]
    init.push(pending.get(key)!.write)
    pending.delete(key)
    for (const next of dependents.get(key) ?? []) if (--pending.get(next)!.count === 0) ready.push(next)
  }
  if (pending.size) {
    // Nodes downstream of a cycle also remain pending. Walk into the cycle
    // before reporting a pointer so the diagnostic identifies a cyclic read.
    const seen = new Map<string, DataAccess>()
    let key = pending.keys().next().value!
    while (!seen.has(key)) {
      const edge = pending.get(key)!.reads.find(r => pending.has(r.name))!
      seen.set(key, edge)
      key = edge.name
    }
    check(false, seen.get(key)!.pointer, 'cyclic attribute initialization')
  }
  return { init, update }
}

function emitter(
  raw: unknown,
  path: string,
  scope: Scope,
  modules: Modules,
  bindings?: MaterialDataBindings[string],
  settingsPath = '',
): EmitterPlan {
  record(raw, path, ['attributes', 'outputs', 'publish', 'use', 'updateMode'])
  const updateMode = 'updateMode' in raw ? raw.updateMode : 'frame'
  check(updateMode === 'frame' || updateMode === 'fixed', path + '/updateMode', 'expected frame or fixed')
  const first = scope.accesses.length
  const { init, update } = linkAttributes(
    'attributes' in raw ? raw.attributes : {},
    path,
    scope,
    'use' in raw ? raw.use : [],
    modules,
  )
  const outputs: Partial<Record<ParticlePort, Reader>> = {}
  if ('outputs' in raw) {
    const p = path + '/outputs'
    record(raw.outputs, p, Object.keys(ports))
    for (const [k, v] of Object.entries(raw.outputs)) {
      const key = k as ParticlePort
      if (typeof v === 'number' && ports[key] === 'float')
        check(v >= 0, child(p, key), 'expected a nonnegative multiplier')
      outputs[key] = link(scope, 'output', v, ports[key], child(p, key))
    }
  }
  let materials: Record<string, Record<string, MaterialReader>> | undefined
  const beforeMaterials = scope.accesses.length
  if (bindings)
    for (const [name, ports] of Object.entries(bindings)) {
      const p = outputPath(settingsPath, name) + '/bindings'
      for (const [key, input] of Object.entries(ports)) {
        const out = ((materials ??= dict())[name] ??= dict())
        const at = child(p, key)
        if (input.type === 'vec4') {
          out[key] = {
            components: input.components.map((lane, i) => {
              const path = child(at + '/components', i)
              return typeof lane === 'object' && 'param' in lane
                ? { param: lane.param, path: path + '/param' }
                : link(scope, 'output', lane, 'float', path)
            }),
          }
        } else out[key] = link(scope, 'output', input.read, input.type, at)
      }
    }
  const materialPose = scope.accesses
    .slice(beforeMaterials)
    .some(
      a => (a.kind === 'field' && !a.explicitPosition) || (a.kind === 'particle' && a.name === 'position'),
    )
  let publish: EmitterPlan['publish']
  if ('publish' in raw) {
    const p = path + '/publish'
    record(raw.publish, p, ['on', 'channel', 'data'])
    const on = 'on' in raw.publish ? raw.publish.on : 'birth'
    check(on === 'birth' || on === 'contact' || on === 'death', p + '/on', 'expected birth, contact or death')
    const { channel, data } = raw.publish
    id(channel, p + '/channel')
    const spec = scope.channels[channel]
    check(spec, p + '/channel', 'undeclared channel')
    record(data, p + '/data', Object.keys(spec.fields))
    const writes: Assignment[] = []
    for (const [key, type] of Object.entries(spec.fields)) {
      const pointer = child(p + '/data', key)
      check(Object.hasOwn(data, key), pointer, 'missing published column')
      writes.push({ name: key, type, path: pointer, read: link(scope, 'publish', data[key], type, pointer) })
      scope.accesses.push({
        pointer,
        name: channel,
        type,
        phase: 'publish',
        kind: 'channel',
        column: key,
        lifetime: 'retained',
        mode: 'write',
      })
    }
    publish = { on, channel, writes }
  }
  check(init.length || Object.keys(outputs).length || publish || materials, path, 'empty emitter data')
  const accesses = scope.accesses.slice(first)
  const eventPublish = !!publish && publish.on !== 'birth'
  if (eventPublish)
    for (const a of accesses) {
      if (a.phase === 'publish')
        check(a.kind !== 'attribute', a.pointer, 'event payloads use the event pose, fields and tables')
    }
  const birthFields = accesses.some(
    a => a.kind === 'field' && (a.phase === 'init' || (!eventPublish && a.phase === 'publish')),
  )
  // Attribute and publication reads may occur before a renderer exists.
  // Compile a per-particle pose provider only for reads that actually need it.
  if (updateMode === 'fixed') {
    check(update.length, path + '/updateMode', 'fixed updates require an attribute update')
    for (const a of accesses)
      if (a.phase === 'update')
        check(
          a.kind !== 'channel',
          a.pointer,
          'retained channels are available after motion, use an output or a frame update',
        )
  }
  const needsPose =
    materialPose ||
    eventPublish ||
    updateMode === 'fixed' ||
    accesses.some(
      a =>
        (a.kind === 'field' && !a.explicitPosition && a.phase !== 'output') ||
        (a.kind === 'particle' &&
          (a.name === 'normal' ||
            a.name === 'velocity' ||
            a.name === 'lifetime' ||
            (a.name === 'position' && a.phase !== 'output'))),
    )
  return {
    init,
    update,
    updateMode,
    outputs,
    birthFields,
    needsPose,
    accesses,
    ...(materials && { materials }),
    ...(publish && { publish }),
  }
}

/** Link one emitter without constructing an effect or a player. */
export function compileEmitterData(
  source: EmitterData,
  scope: DataReadScope = {},
  path = '/emitter',
): EmitterPlan {
  const raw = readSource(source, scope, path)
  const context = readScope(raw.scope)
  const registry = raw.scope as DataReadScope
  const modules = declareModules('modules' in registry ? registry.modules : {}, '/scope/modules')
  return freeze(emitter(raw.source, path, context, modules))
}

export function compileData(
  source: EffectDefinition,
  resources: Resources,
  bindings?: MaterialDataBindings,
): DataPlan | undefined {
  const d = source.data ?? {}
  const layers = source.layers ?? {}
  const bound = Object.entries(bindings ?? {}).filter(([, outputs]) =>
    Object.values(outputs).some(v => Object.keys(v).length),
  )
  if (!source.data && !bound.length) return undefined
  const registry = withDataFields(source, resources)
  const fields = dict<FieldType>(),
    tables = dict<DataShape>(),
    channels = dict<Channel>(),
    emitters = dict<EmitterPlan>()
  const accesses: DataAccess[] = []
  for (const [field, type] of fieldRegistry(registry)) fields[field] = type
  for (const [key, layer] of Object.entries(layers)) {
    if (layer.type !== 'emitter') continue
    for (const [id, { gain }] of outputsOf(layer.settings)) {
      if (gain && typeof gain === 'object' && !Array.isArray(gain)) {
        const pointer = outputPath(child('/layers', key) + '/settings', id) + '/gain/attribute'
        accesses.push({
          pointer,
          phase: 'output',
          kind: 'attribute',
          lifetime: 'particle',
          mode: 'read',
          type: 'float',
          name: gain.attribute,
        })
      }
    }
  }
  for (const [key, value] of list('tables' in d ? d.tables : {}, '/data/tables')) {
    shape(value, child('/data/tables', key))
    tables[key] = { ...value }
  }
  for (const [key, value] of list('channels' in d ? d.channels : {}, '/data/channels')) {
    channels[key] = channelDefinition(value, child('/data/channels', key))
  }
  const modules = declareModules('modules' in d ? d.modules : {}, '/data/modules')
  const receiving = new Map(list('emitters' in d ? d.emitters : {}, '/data/emitters'))
  for (const [key] of bound) if (!receiving.has(key)) receiving.set(key, {})
  for (const [key, raw] of receiving) {
    const path = child('/data/emitters', key)
    check(Object.hasOwn(layers, key) && layers[key].type === 'emitter', path, 'expected an emitter layer')
    const plan = (emitters[key] = emitter(
      raw,
      path,
      { channels, fields, tables, accesses, attributes: dict<DataType>() },
      modules,
      bindings && Object.hasOwn(bindings, key) ? bindings[key] : undefined,
      child('/layers', key) + '/settings',
    ))
    const layer = layers[key]
    // Module expansion resolves any prefix/remap before views read their keys.
    if (layer.type === 'emitter') {
      const reads: DataAccess[] = [],
        settings = child('/layers', key) + '/settings'
      function read(name: string, pointer: string) {
        const init = plan.init.find(a => a.name === name)
        if (!init) return // The output validator reports unresolved keys.
        reads.push({
          pointer,
          phase: 'output',
          kind: 'attribute',
          lifetime: 'particle',
          mode: 'read',
          type: init.type,
          name,
        })
      }
      const selection = layer.settings.meshSelection
      if (selection?.by === 'attribute') read(selection.attribute, settings + '/meshSelection/attribute')
      for (const [id, { sort }] of outputsOf(layer.settings)) {
        if (sort?.by === 'attribute') read(sort.attribute, outputPath(settings, id) + '/sort/attribute')
      }
      if (reads.length) {
        accesses.push(...reads)
        emitters[key] = { ...plan, accesses: [...plan.accesses, ...reads] }
      }
    }
    if (plan.publish?.on === 'contact')
      check(
        layer.type === 'emitter' && layer.simulation?.contact,
        path + '/publish/on',
        'expected a contact response',
      )
  }
  for (const [name, item] of Object.entries(modules)) {
    check(item.used, child('/data/modules', name), 'module has no receiving emitter')
  }
  return freeze({ fields, tables, channels, emitters, accesses })
}
