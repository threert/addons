import { check, child } from '../error.ts'
import { freeze, id, record, snapshot } from '../source.ts'
import { channelDefinition, dict } from '../data/values.ts'
import type { Channel, DataAccess, EffectProgram } from '../types.ts'
import type { GpuChannelMap } from './bursts.ts'
export * from './bursts.ts'

type Registry = Readonly<Record<string, Channel>>
export interface ChannelPlan {
  readonly names: readonly string[]
  readonly frame: boolean
  readonly subscription?: GpuChannelMap
  readonly rows: number
  readonly control: boolean
  /** One vec4 per scalar or vector read. W is the presence bit. */
  readonly readWords: number
  /** Sender ids, a fault count and sparse batch, index and payload columns. */
  readonly publishWords: number
}

export function payloadWords(channel: Channel) {
  return Object.values(channel.fields).reduce((n, t) => n + (t === 'vec3' ? 3 : 1), 0)
}
function checkedChannel(input: unknown, path: string) {
  const result = channelDefinition(input, path)
  check(result.overflow !== 'error', path + '/overflow', 'device channels require drop-oldest or drop-newest')
  check(result.capacity <= 1 << 20, path + '/capacity', 'device channels support up to 1048576 rows')
  check(result.lifetime < 0x100000000, path + '/lifetime', 'channel lifetime exceeds the device clock')
  check(Object.keys(result.fields).length <= 64, path + '/fields', 'device channels support up to 64 columns')
  return result
}
export function checkedDefinitions(input: Registry) {
  const base = '/gpuChannels'
  record(input, base)
  const source = snapshot({ gpuChannels: input }).gpuChannels as Registry,
    channels = dict<Channel>()
  const entries = Object.entries(source)
  check(entries.length > 0 && entries.length <= 256, base, 'expected 1 to 256 channels')
  for (const [key, raw] of entries) {
    const path = child(base, key)
    id(key, path)
    channels[key] = checkedChannel(raw, path)
  }
  return freeze(channels)
}

export function channelStorage(
  accesses: readonly DataAccess[],
  channels: Registry,
  publish: string | undefined,
  capacity: number,
  frame = false,
  subscription?: GpuChannelMap,
) {
  const names = new Set<string>()
  if (subscription) names.add(subscription.channel)
  const control = frame || !!subscription
  const rows = subscription ? channels[subscription.channel].capacity : 0
  let readWords = control ? 4 : 0
  for (const access of accesses)
    if (access.kind === 'channel') {
      names.add(access.name)
      if (access.mode === 'read') readWords += 4
    }
  const publishWords = publish ? 3 + capacity * (2 + payloadWords(channels[publish])) : 0
  return Object.freeze({
    names: Object.freeze([...names]),
    readWords,
    publishWords,
    frame,
    subscription,
    rows,
    control,
  })
}

/** A registered name belongs to the shared device registry throughout a
 * prepared library. It cannot simultaneously refer to a play's host queue. */
export function channelPlan(
  program: EffectProgram,
  key: string,
  definitions: Registry | undefined,
  capacity: number,
  subscription?: GpuChannelMap,
  sharedReads?: ReadonlySet<string>,
): ChannelPlan | undefined {
  const data = program.data,
    emitter = data?.emitters[key]
  if (!data || !definitions) return
  // Secondary views referencing the same expression share its resident
  // material column and the corresponding device channel input slots.
  const aliases = sharedReads ? [...sharedReads] : []
  const uses =
    emitter?.accesses.filter(
      a =>
        a.kind === 'channel' && !aliases.some(path => a.pointer === path || a.pointer.startsWith(path + '/')),
    ) ?? []
  if (!subscription && !uses.some(a => Object.hasOwn(definitions, a.name))) return
  const plan = channelStorage(
    uses,
    data.channels,
    emitter?.publish?.channel,
    capacity,
    emitter?.updateMode === 'frame' && emitter.update.length > 0,
    subscription,
  )
  for (const channel of plan.names) {
    const at = child('/data/channels', channel)
    const expected = data.channels[channel]
    check(Object.hasOwn(definitions, channel), at, 'an emitter cannot mix host and device channels')
    const bound = checkedChannel(definitions[channel], child('/gpuChannels', channel))
    for (const field of ['capacity', 'lifetime', 'overflow'] as const)
      check(
        expected[field] === bound[field],
        child(at, field),
        'channel policy disagrees with the registered channel',
      )
    for (const name of new Set([...Object.keys(expected.fields), ...Object.keys(bound.fields)])) {
      check(
        expected.fields[name] === bound.fields[name],
        child(at + '/fields', name),
        'channel field disagrees with its registered type',
      )
    }
  }
  if (emitter?.publish?.on === 'contact')
    check(
      program.simulation?.layers[key]?.contact?.once !== false,
      child('/layers', key) + '/simulation/contact/once',
      'retained publication requires a single contact per particle',
    )
  return plan
}
