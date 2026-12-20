import { check, child } from '../error.ts'
import { freeze, id, record, snapshot } from '../source.ts'
import { name } from '../data/values.ts'
import type { Channel, EffectProgram } from '../types.ts'

/** Column names of an existing authored channel. Position and velocity are
 * added in world space. Tint and gain multiply the template's initial values. */
export interface GpuChannelMap {
  readonly channel: string
  readonly source?: string
  readonly position?: string
  readonly velocity?: string
  readonly normal?: string
  readonly tint?: string
  readonly gain?: string
}
export interface GpuChannelBinding extends GpuChannelMap {
  /** Existing immediate, signal-triggered burst track of the receiving layer. */
  readonly track: string
}
export type GpuChannelBursts = Readonly<Record<string, Readonly<Record<string, GpuChannelBinding>>>>

const types = { position: 'vec3', velocity: 'vec3', normal: 'vec3', tint: 'vec3', gain: 'float' } as const
export function checkMapping(
  binding: GpuChannelMap,
  path: string,
  channels?: Readonly<Record<string, Channel>>,
) {
  record(binding as unknown, path, ['channel', 'source', ...Object.keys(types)])
  id(binding.channel, path + '/channel')
  if ('source' in binding) name(binding.source, path + '/source')
  const spec = channels && Object.hasOwn(channels, binding.channel) ? channels[binding.channel] : undefined
  if (channels) check(spec, path + '/channel', 'undeclared device channel')
  for (const key of Object.keys(types) as (keyof typeof types)[]) {
    if (!(key in binding)) continue
    const column = binding[key],
      p = child(path, key)
    id(column, p)
    if (spec)
      check(
        Object.hasOwn(spec.fields, column) && spec.fields[column] === types[key],
        p,
        'expected a ' + types[key] + ' channel column',
      )
  }
}

export function channelBurst(
  program: EffectProgram,
  key: string,
  input: GpuChannelBursts | undefined,
  definitions: Readonly<Record<string, Channel>> | undefined,
) {
  const effect = program.definition.id
  if (!input || !Object.hasOwn(input, effect) || !Object.hasOwn(input[effect], key)) return
  const binding = input[effect][key],
    { track: name, ...map } = binding
  const path = child(child('/channelBursts', effect), key)
  check(definitions, path, 'channel subscriptions require a GPU registry')
  check(
    program.data && Object.hasOwn(program.data.channels, binding.channel),
    path + '/channel',
    'the receiving effect must declare this channel',
  )
  checkMapping(map, path, definitions)
  const track = Object.hasOwn(program.tracks, name) ? program.tracks[name] : undefined
  check(
    track &&
      track.rule.layer === key &&
      track.rule.kind === 'burst' &&
      track.rule.on &&
      !track.startUs &&
      !track.periodUs,
    path + '/track',
    'expected an immediate signal-triggered burst on the receiving layer',
  )
  check(program.definition.finish !== 'idle', '/finish', 'an idle effect cannot wait for channel messages')
  const layer = program.layers[key]
  check(layer.type === 'emitter', path, 'expected an emitter')
  const inputs = layer.inputs ?? {}
  const { position, direction } = inputs
  check(
    !position || Array.isArray(position) || 'event' in position,
    path + '/position',
    'expected a fixed or event point',
  )
  check(
    !position || !('event' in position) || binding.position,
    path + '/position',
    'expected a channel point column',
  )
  check(
    !direction || Array.isArray(direction) || 'event' in direction,
    path + '/normal',
    'expected a fixed or event direction',
  )
  check(
    !direction || !('event' in direction) || binding.normal,
    path + '/normal',
    'expected a normal column for launch alignment',
  )
  for (const key of ['tint', 'gain'] as const) {
    const value = inputs[key]
    if (typeof value === 'object' && 'event' in value)
      check(binding[key], path + '/' + key, 'event appearance requires a channel column')
    if (binding[key] && typeof value === 'object' && 'param' in value)
      check(
        program.definition.params![value.param].read !== 'live',
        path + '/' + key,
        'mapped launch values cannot be overwritten by live parameters',
      )
  }
  const rows = definitions[binding.channel].capacity
  return { binding, track, capacity: track.rule.count * rows, rows }
}

export function captureChannelBursts(input: GpuChannelBursts): GpuChannelBursts {
  const base = '/channelBursts'
  record(input, base)
  const copy = snapshot({ channelBursts: input }).channelBursts as GpuChannelBursts
  for (const [effect, layers] of Object.entries(copy)) {
    const effectPath = child(base, effect)
    id(effect, effectPath)
    record(layers as unknown, effectPath)
    check(Object.keys(layers).length > 0, effectPath, 'expected one or more layer bindings')
    for (const [key, spec] of Object.entries(layers)) {
      const path = child(effectPath, key)
      id(key, path)
      record(spec as unknown, path)
      const { track, ...mapping } = spec
      id(track, path + '/track')
      checkMapping(mapping, path)
    }
  }
  return freeze(copy)
}

export function validateChannelTargets(programs: Iterable<EffectProgram>, input: GpuChannelBursts) {
  const byId = new Map(Array.from(programs, p => [p.definition.id, p]))
  for (const [effect, layers] of Object.entries(input)) {
    const path = child('/channelBursts', effect),
      p = byId.get(effect)
    check(p, path, 'unknown channel target effect')
    for (const key of Object.keys(layers))
      check(
        Object.hasOwn(p.layers, key) && p.layers[key].type === 'emitter',
        child(path, key),
        'unknown channel target emitter',
      )
  }
}
