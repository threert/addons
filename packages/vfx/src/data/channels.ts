import { check, child } from '../error.ts'
import { record } from '../source.ts'
import { dict, micros, name, row } from './values.ts'
import type { Channel, ChannelInput, ChannelMessage } from './types.ts'
import type { Messages } from './plan.ts'

type Queue = {
  definition: Channel
  lifetime: number
  entries: Entry[]
  byId: Map<string, Entry>
}
type Entry = { at: number; key: string; message: ChannelMessage }
type Layout = Readonly<Record<string, Channel>>
const pathFor = (key: string) => child('/data/channels', key)
const before = (a: Entry, b: Entry) =>
  a.at !== b.at
    ? a.at < b.at
    : a.message.source !== b.message.source
      ? a.message.source < b.message.source
      : a.message.id < b.message.id

/** A channel retains a bounded, timestamp-ordered history including future occurrences.
 * The pair (source,id) identifies a retry while the occurrence is retained. */
export class Channels {
  readonly queues = dict<Queue>()
  readonly now: number
  readonly layout: Layout
  readonly counts = { published: 0, dropped: 0, duplicates: 0, expired: 0 }

  constructor(layout: Layout, now = 0) {
    this.layout = layout
    this.now = now
    for (const [key, definition] of Object.entries(layout)) {
      this.queues[key] = {
        definition,
        lifetime: Math.round(definition.lifetime * 1e6),
        entries: [],
        byId: new Map(),
      }
    }
  }

  // Stage expirations and burst publications together, then commit the whole tick.
  next(now: number) {
    const draft = new Channels(this.layout, now)
    Object.assign(draft.counts, this.counts)
    for (const [key, q] of Object.entries(this.queues)) {
      const target = draft.queues[key]
      for (const item of q.entries) {
        if (now - item.at >= q.lifetime) {
          draft.counts.expired++
          continue
        }
        target.entries.push(item)
        target.byId.set(item.key, item)
      }
    }
    return draft
  }
  get size() {
    return Object.values(this.queues).reduce((n, q) => n + q.entries.length, 0)
  }

  send(channel: string, input: ChannelInput, fromParticle = false) {
    const path = pathFor(channel),
      q = this.queues[channel]
    check(q, path, 'undeclared channel')
    record(input, path, ['id', 'source', 'time', 'data'])
    name(input.source, path + '/source')
    name(input.id, path + '/id')
    const key = JSON.stringify([input.source, input.id])
    const previous = q.byId.get(key)
    const at = input.time === undefined ? (previous?.at ?? this.now) : micros(input.time, path + '/time')
    const data = row(q.definition.fields, input.data, path + '/data')
    if (previous) {
      check(
        previous.at === at && JSON.stringify(previous.message.data) === JSON.stringify(data),
        path + '/id',
        'conflicting retained occurrence',
      )
      this.counts.duplicates++
      return false
    }
    check(fromParticle || at >= this.now, path + '/time', 'channel occurrence is in the past')
    if (this.now - at >= q.lifetime) {
      this.counts.expired++
      return false
    }
    const message = Object.freeze({ id: input.id, source: input.source, time: at / 1e6, data })
    const entry = { key, at, message },
      list = q.entries
    let lo = 0,
      hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (before(list[mid], entry)) lo = mid + 1
      else hi = mid
    }
    if (list.length === q.definition.capacity) {
      const policy = q.definition.overflow
      check(policy !== 'error', path + '/capacity', 'channel capacity exhausted')
      this.counts.dropped++
      if (policy === 'drop-oldest') {
        if (lo === 0) return false
        q.byId.delete(list.shift()!.key)
        lo--
      } else {
        if (lo === list.length) return false
        q.byId.delete(list.pop()!.key)
      }
    }
    list.splice(lo, 0, entry)
    q.byId.set(key, entry)
    this.counts.published++
    return true
  }

  read(key: string) {
    const q = this.queues[key]
    check(q, pathFor(key), 'undeclared channel')
    const visible: ChannelMessage[] = []
    for (const item of q.entries) {
      if (item.at > this.now) break
      visible.push(item.message)
    }
    return Object.freeze(visible)
  }

  snapshot(): Messages {
    const visible = dict<readonly ChannelMessage[]>()
    for (const key of Object.keys(this.queues)) visible[key] = this.read(key)
    return Object.freeze(visible)
  }
  dispose() {
    for (const q of Object.values(this.queues)) {
      q.entries.length = 0
      q.byId.clear()
    }
  }
}
