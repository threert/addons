import { check, child } from '../../../error.ts'
import { header, type Ring } from '../../../channels/layout.ts'
import { outbox } from '../../channels/publish.ts'
import type { Collection, SavedFrame } from '../target.ts'
import { filePath } from './format.ts'

export function validateDraw(header: Uint32Array, capacity: number, at: string) {
  // A newly allocated/reset pool can have the entire draw command cleared.
  check(
    (header[0] === 6 || (header[0] === 0 && header[1] === 0)) &&
      header[1] <= capacity &&
      header[2] === 0 &&
      header[3] === 0,
    at,
    'invalid particle draw arguments',
  )
  check(header[4] <= capacity && header[5] <= capacity, at, 'invalid compaction counts')
}

interface Sender {
  source: number
  issued: number
  channel: string
}
export function validateRing(
  words: Uint32Array,
  ring: Ring,
  epoch: number,
  senders: ReadonlyMap<number, Sender>,
  at: string,
) {
  const { base, stride, spec, columns } = ring,
    capacity = spec.capacity
  const head = words[base],
    count = words[base + 1]
  check(head < capacity && count <= capacity, at, 'invalid ring head or retained count')
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length)
  const lanes = Object.entries(columns).flatMap(([key, offset]) =>
    spec.fields[key] === 'uint'
      ? []
      : spec.fields[key] === 'float'
        ? [offset]
        : [offset, offset + 1, offset + 2],
  )
  let previous = 0,
    timestamp = 0
  for (let i = 0; i < count; i++) {
    const row = base + header + ((head + i) % capacity) * stride
    const stamp = words[row],
      time = words[row + 1] * 1e6 + words[row + 2]
    const source = words[row + 3],
      owner = words[row + 6]
    check(
      stamp > 0 && stamp >= previous && stamp <= epoch && time >= timestamp && words[row + 2] < 1e6,
      at,
      'invalid message clock',
    )
    const sender = senders.get(owner),
      batch = words[row + 4]
    check(
      sender &&
        sender.source === source &&
        sender.channel === ring.name &&
        batch > 0 &&
        batch <= sender.issued,
      at,
      'invalid message owner or missing original publisher',
    )
    for (const lane of lanes) check(Number.isFinite(floats[row + lane]), at, 'invalid message field')
    previous = stamp
    timestamp = time
  }
}

// All offsets and lengths here come from the trusted destination layout.
export function validatePayload(
  collection: Collection,
  saved: SavedFrame,
  offsets: readonly number[],
  data: Uint8Array,
) {
  const words = (source: number) =>
    new Uint32Array(
      data.buffer,
      data.byteOffset + offsets[source],
      collection.sources[source].buffer.size / 4,
    )
  const registry = collection.registry
  const senders = new Map<number, Sender>()
  for (const [i, layer] of collection.layers.entries()) {
    const at = child(filePath + '/layers', layer.name)
    const { plan, publisher } = layer.state
    const cp = saved.all[i].cp
    const counters = words(layer.header)
    validateDraw(counters, plan.capacity, at + '/indirect')
    check(
      counters[13] === cp.tick &&
        counters[15] === cp.frame &&
        counters[14] <= Math.min(cp.tick, plan.maxStepsPerUpdate),
      at + '/stats',
      'particle stats and simulation clock disagree',
    )
    const records = words(layer.records),
      stride = plan.layout.stride / 4
    const f = new Float32Array(records.buffer, records.byteOffset, records.length)
    const attrs = [...Object.values(plan.layout.attributes), ...Object.values(plan.layout.inputs)]
    const floats = attrs.filter(c => c.type !== 'uint')
    const frame = collection.sources[layer.records].extra?.find(c => c.name === 'frameClock')?.start
    for (let j = 0; j < counters[1]; j++) {
      const k = j * stride
      check(
        records[k + 16] > 0 && records[k + 16] <= cp.issued && records[k + 18] <= cp.tick,
        at + '/particles',
        'invalid particle batch or birth tick',
      )
      check(records[k + 19] <= 7, at + '/particles', 'invalid native collision flags')
      if (frame !== undefined) {
        const t = k + frame
        const birth = records[t] * 1e6 + records[t + 1],
          last = records[t + 2] * 1e6 + records[t + 3]
        check(
          records[t + 1] < 1e6 &&
            records[t + 3] < 1e6 &&
            birth <= last &&
            last <= Math.round(cp.elapsed * 1e6),
          at + '/particles',
          'invalid frame attribute clock',
        )
      }
      check(
        f[k + 3] >= 0 && f[k + 3] <= f[k + 7] && f[k + 7] > 0,
        at + '/particles',
        'invalid particle age or lifetime',
      )
      for (let n = 0; n < 28; n++) {
        if (n >= 16 && n < 20) continue
        check(Number.isFinite(f[k + n]), at + '/particles', 'nonfinite particle data')
      }
      for (const column of floats)
        for (let n = 0; n < 4; n++)
          check(Number.isFinite(f[k + column.offset / 4 + n]), at + '/particles', 'nonfinite particle column')
    }

    const log = words(layer.log),
      values = new Float32Array(log.buffer, log.byteOffset, log.length)
    for (let j = 0; j < Math.min(counters[12], plan.eventCapacity); j++) {
      const start = 16 * j
      check(
        log[start] <= 2 && log[start + 1] > 0 && log[start + 1] <= cp.issued,
        at + '/events',
        'invalid event kind or owner',
      )
      for (let n = 4; n < 16; n++)
        check(Number.isFinite(values[start + n]), at + '/events', 'nonfinite event field')
    }
    if (publisher !== undefined) {
      const start = outbox(plan)
      check(
        plan.emitter.publish &&
          log[start + 1] === publisher &&
          registry?.state.sources[log[start]] === plan.channels?.source,
        at + '/publisher',
        'invalid publication identity',
      )
      senders.set(publisher, { channel: plan.emitter.publish.channel, source: log[start], issued: cp.issued })
    }
    for (const { banks } of layer.stages)
      for (const { indices, allocation } of banks) {
        if (allocation.format !== 'f32') continue
        for (const index of indices) {
          const bank = words(index)
          check(
            new Float32Array(bank.buffer, bank.byteOffset, bank.length).every(Number.isFinite),
            at + '/stages',
            'nonfinite stage data',
          )
        }
      }
  }
  if (registry) {
    const { state, banks } = registry,
      stamp = saved.entry.channels!
    for (const [bank, index] of banks.entries()) {
      const u = words(index)
      for (const ring of state.rings.values()) {
        // An aborted epoch may leave tentative rows only in the inactive bank.
        validateRing(
          u,
          ring,
          stamp.epoch + Number(bank !== stamp.bank),
          senders,
          child(filePath + '/channels', ring.name) + '/banks/' + bank,
        )
      }
    }
    const clock = words(registry.control)
    check(clock[1] < 1e6 && clock[3] === 0, filePath + '/channels/clock', 'invalid device channel control')
  }
}
