import { child } from '../../error.ts'
import { birthPhaseMask } from '../../execution/launch-phase.ts'
import type { GpuParticleLayout } from '../pool/types.ts'
import type { AuthoredColumn } from '../diagnostics/columns.ts'
import { header, prefix, type Ring } from '../../channels/layout.ts'

export interface BufferSource {
  readonly buffer: GPUBuffer
  readonly pointer: string
  readonly field?: string
  readonly layout?: GpuParticleLayout
  readonly extra?: readonly AuthoredColumn[]
  readonly stageIds?: readonly string[]
  readonly drawWords?: readonly string[]
  readonly bank?: number
  readonly rings?: ReadonlyMap<string, Ring>
  readonly kind?: 'header' | 'event'
  readonly eventCapacity?: number
}
const counters = [
  'vertexCount',
  'alive',
  'firstVertex',
  'firstInstance',
  'prior',
  'admitted',
  'requested',
  'dropped',
  'killed',
  'expired',
  'faults',
  'contacts',
  'eventReservations',
  'tick',
  'steps',
  'frame',
]
const events = [
  'kind',
  'batch',
  'index',
  'reserved',
  'position',
  'position',
  'position',
  'time',
  'velocity',
  'velocity',
  'velocity',
  'age',
  'normal',
  'normal',
  'normal',
  'lifetime',
]
const ringCounters = [
  'head',
  'retained',
  'published',
  'dropped',
  'expired',
  'faults',
  'writeStart',
  'skipped',
  'kept',
]
const metadata = ['epoch', 'seconds', 'micros', 'source', 'batch', 'index', 'publisher']

/** Addresses refer to a physical row, even when it has aged out of the ring. */
function channel(ring: Ring, bank: number, offset: number) {
  let pointer = child('/channels', ring.name) + '/banks/' + bank
  if (offset < header) {
    const field = ringCounters[offset] ?? 'reserved' + offset
    return { pointer: child(pointer, field), field }
  }
  const index = Math.floor((offset - header) / ring.stride),
    lane = (offset - header) % ring.stride
  pointer = child(pointer + '/rows', index)
  if (lane < prefix) return { pointer: child(pointer, metadata[lane]), field: metadata[lane] }
  for (const [name, start] of Object.entries(ring.columns)) {
    const i = lane - start,
      vector = ring.spec.fields[name] === 'vec3'
    if (i >= 0 && i < (vector ? 3 : 1))
      return {
        pointer: child(pointer + '/data', name) + (vector ? '/' + i : ''),
        field: name + (vector ? '[' + i + ']' : ''),
      }
  }
  return { pointer: child(pointer, lane), field: 'word[' + lane + ']' }
}

function particle(layout: GpuParticleLayout, offset: number, extra: readonly AuthoredColumn[] = []) {
  const bytes = 4 * offset
  for (const [name, start, scalar] of [
    ['position', layout.positionAge, 'age'],
    ['velocity', layout.velocityLifetime, 'lifetime'],
    ['normal', layout.normalSize, 'size'],
    ['tint', layout.tintGain, 'gain'],
    ['output/offset', layout.offsetSize, 'output/size'],
    ['output/tint', layout.outputTintGain, 'output/gain'],
  ] as const) {
    const i = (bytes - start) / 4
    if (i >= 0 && i < 4) return i === 3 ? scalar : name + '/' + i
  }
  const id = (bytes - layout.identity) / 4
  if (id >= 0 && id < 4) return ['batch', 'index', 'birthTick', 'flags'][id]
  for (const group of ['inputs', 'attributes'] as const)
    for (const [name, column] of Object.entries(layout[group])) {
      const i = (bytes - column.offset) / 4
      const width = column.type === 'vec4' ? 4 : column.type === 'vec3' ? 3 : 1
      if (i >= 0 && i < width) return child(group, name) + (width > 1 ? '/' + i : '')
    }
  for (const { name, start, length } of extra)
    if (offset >= start && offset < start + length) return child('authored', name) + '/' + (offset - start)
  return 'word/' + offset
}

export function location(source: Omit<BufferSource, 'buffer'>, word: number, changedBits = 0) {
  const { layout, pointer, kind } = source
  if (source.rings && source.bank !== undefined)
    for (const ring of source.rings.values()) {
      if (word >= ring.base && word < ring.base + ring.words)
        return channel(ring, source.bank, word - ring.base)
    }
  if (layout) {
    const size = layout.stride / 4,
      slot = particle(layout, word % size, source.extra)
    const key = slot === 'flags' && changedBits && (changedBits & ~birthPhaseMask) === 0 ? 'birthPhase' : slot
    return {
      pointer: child(pointer, Math.floor(word / size)) + '/' + key,
      field: key.replace(/\/(\d+)$/, '[$1]').replaceAll('/', '.'),
    }
  }
  if (kind === 'header' && word < counters.length)
    return { pointer: child(pointer, counters[word]), field: counters[word] }
  if (source.drawWords?.[word])
    return { pointer: child(pointer, source.drawWords[word]), field: source.drawWords[word] }
  if (source.stageIds && word < source.stageIds.length * 2) {
    const index = Math.floor(word / 2),
      key = word % 2 ? 'outOfBoundsWrites' : 'invalidValues'
    return { pointer: child(pointer, index) + '/' + key, field: source.stageIds[index] + '.' + key }
  }
  if (kind === 'event' && word < (source.eventCapacity ?? 0) * 16) {
    const i = word % 16,
      key = events[i],
      slot = i >= 4 && i % 4 !== 3 ? i % 4 : undefined
    return {
      pointer: child(pointer, Math.floor(word / 16)) + '/' + key + (slot === undefined ? '' : '/' + slot),
      field: key + (slot === undefined ? '' : '[' + slot + ']'),
    }
  }
  return { pointer: child(pointer, word), field: (source.field ?? 'word') + '[' + word + ']' }
}
