import { check, child, EffectError, fail } from '../../../error.ts'
import { record, freeze } from '../../../source.ts'
import { integer } from '../../../diagnostics/json.ts'
import type { ChannelClock } from '../../channels/state.ts'
import { checkedFields } from '../../pool/plan.ts'
import type { ArchiveClock, Collection, LayerClock, SavedFrame } from '../target.ts'
import { filePath } from './format.ts'

const path = filePath + '/clock'
const word = (value: unknown, at: string) => integer(value as number, at, 0, 0xffffffff)

export function clockOf(saved: SavedFrame): ArchiveClock {
  const { channels, layers } = saved.host()
  return {
    channels,
    layers: Object.fromEntries(
      Object.keys(layers)
        .sort()
        .map(key => [key, layers[key]]),
    ),
  }
}

function time(elapsed: unknown, remainder: unknown, at: string) {
  check(
    typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0,
    at + '/elapsed',
    'expected nonnegative elapsed time',
  )
  check(
    typeof remainder === 'number' && Math.abs(remainder) <= 4 * Number.EPSILON * Math.max(elapsed, 1),
    at + '/remainder',
    'invalid compensated clock residual',
  )
  return { elapsed, remainder }
}

function channelClock(input: unknown): ChannelClock {
  const at = path + '/channels'
  record(input, at, ['epoch', 'time', 'current', 'generation', 'elapsed', 'remainder'])
  const { elapsed, remainder } = time(input.elapsed, input.remainder, at)
  const epoch = word(input.epoch, at + '/epoch')
  const generation = integer(input.generation as number, at + '/generation', 0)
  const current = epoch % 2 === 0 ? 0 : 1
  check(input.current === current, at + '/current', 'bank does not match its committed epoch')
  check(
    elapsed < 4294967296 && input.time === Math.round(elapsed * 1e6) / 1e6,
    at + '/time',
    'invalid channel time',
  )
  return { epoch, time: input.time, generation, current, elapsed, remainder }
}

export function parseClock(input: unknown, collection: Collection): ArchiveClock {
  record(input, path, collection.registry ? ['channels', 'layers'] : ['layers'])
  const channels = collection.registry ? channelClock(input.channels) : undefined
  const raw = input.layers
  record(raw, path + '/layers')
  check(Object.keys(raw).length === collection.layers.length, path + '/layers', 'unexpected layer count')
  const layers: Record<string, LayerClock> = Object.create(null)
  for (const {
    name,
    state: { plan },
    pool,
    stages,
  } of collection.layers) {
    const at = child(path + '/layers', name),
      row = raw[name]
    check(Object.hasOwn(raw, name), at, 'missing clock')
    record(row, at, ['frame', 'tick', 'issued', 'elapsed', 'remainder', 'stageFrames', 'fields', 'cursor'])
    const frame = word(row.frame, at + '/frame'),
      tick = word(row.tick, at + '/tick'),
      issued = word(row.issued, at + '/issued')
    const { elapsed, remainder } = time(row.elapsed, row.remainder, at)
    const scaled = elapsed * plan.hz
    check(
      tick === Math.floor(scaled + Math.max(1e-9, 4 * Number.EPSILON * scaled)) &&
        (frame > 0 || elapsed === 0),
      at + '/tick',
      'pool tick does not match the elapsed time and simulation frequency',
    )
    check(
      Array.isArray(row.stageFrames) && row.stageFrames.length === stages.length,
      at + '/stageFrames',
      'unexpected stage frame count',
    )
    const stageFrames = row.stageFrames.map((n, i) => word(n, child(at + '/stageFrames', i)))
    let fields: LayerClock['fields']
    try {
      fields = checkedFields(plan.fieldTypes, row.fields as typeof plan.fields, plan.maxFields)
    } catch (error) {
      if (!(error instanceof EffectError)) throw error
      fail(at + '/fields' + error.pointer.replace(/^\/(?:pool|data)\/fields/, ''), error.expected)
    }
    let cursor: LayerClock['cursor']
    if (channels && collection.registry!.state.owners.active.get(pool)?.cursor) {
      const c = row.cursor
      record(c, at + '/cursor', ['generation', 'through'])
      const generation = integer(c.generation as number, at + '/cursor/generation', -1, channels.generation)
      const through = word(c.through, at + '/cursor/through')
      check(
        generation !== channels.generation || through <= channels.epoch,
        at + '/cursor/through',
        'cursor exceeds channel epoch',
      )
      cursor = { generation, through }
    } else check(row.cursor === undefined, at + '/cursor', 'unexpected channel cursor')
    layers[name] = { frame, tick, issued, elapsed, remainder, fields, stageFrames, cursor }
  }
  return freeze({ channels, layers })
}
