import { Channels } from '../data/channels.ts'
import { compileData } from '../data/compile.ts'
import { micros, name } from '../data/values.ts'
import { check, child } from '../error.ts'
import { record, snapshot } from '../source.ts'
import type {
  Channel,
  ChannelInput,
  ChannelMessage,
  DataShape,
  EffectDefinition,
  EffectInstance,
} from '../types.ts'

export type SharedLayout = Readonly<Record<string, Channel>>
export type SharedName<C extends SharedLayout> = keyof C & string
type Send<C extends SharedLayout> = {
  [K in SharedName<C>]: [channel: K, input: ChannelInput<C[K]['fields']>]
}[SharedName<C>]
type Local<D extends EffectDefinition> = NonNullable<NonNullable<D['data']>['channels']>
export type SharedBridgeOptions<C extends SharedLayout, D extends EffectDefinition> = {
  [K in SharedName<C>]: {
    channel: K
    source: string
    /** World time corresponding to the producer's local time zero. */
    start?: number
    local: {
      [P in keyof Local<D> & string]: string extends keyof Local<D> | keyof C[K]['fields']
        ? P
        : Local<D>[P]['fields'] extends C[K]['fields']
          ? C[K]['fields'] extends Local<D>[P]['fields']
            ? P
            : never
          : never
    }[keyof Local<D> & string]
  }
}[SharedName<C>]

export interface SharedLease {
  readonly active: boolean
  release(): void
}
export interface SharedSubscription<S extends DataShape = DataShape> extends SharedLease {
  /** Unseen rows from the last committed frame, in channel order. */
  pull(): readonly ChannelMessage<S>[]
  /** A throwing visitor leaves the failed row and subsequent rows available for retry. */
  consume(visit: (message: ChannelMessage<S>) => void): number
}
export interface SharedSubscriptionOptions {
  /** Include visible retained rows on attachment. Defaults to true. */
  replay?: boolean
  onRelease?: () => void
}
interface Bridge {
  lease: SharedLease
  capture: (draft: Channels, commit: (() => void)[]) => void
}

function layoutOf<C extends SharedLayout>(layout: C) {
  // Run the same channel validation, duration quantization and freezing as local data.
  record(layout, '/data/channels')
  const channels = snapshot(layout) as SharedLayout
  const plan = compileData(
    { id: 'Shared', layers: {}, timeline: {}, data: { channels } },
    { materials: new Map(), meshes: new Set() },
  )!
  return plan.channels as C
}

function lease(drop: (() => void) | undefined): SharedLease {
  return Object.freeze({
    get active() {
      return !!drop
    },
    release() {
      const cleanup = drop
      drop = undefined
      cleanup?.()
    },
  })
}

/** Writes are bounded immediately. Only advance() makes them visible. Time is
 * absolute, in seconds. An equal-time commit is a new frame with zero delta. */
export class SharedChannels<const C extends SharedLayout = SharedLayout> {
  readonly layout: C
  readonly #subscriptions = new Set<SharedLease>()
  readonly #bridges = new Map<string, Bridge>()
  #live: Channels
  #pending?: Channels
  #snapshot: ReturnType<Channels['snapshot']>
  #revision = 0
  #reading = 0
  #disposed = false

  constructor(layout: C) {
    this.layout = layoutOf(layout)
    this.#live = new Channels(this.layout)
    this.#snapshot = this.#live.snapshot()
  }
  get time() {
    return this.#live.now / 1e6
  }
  get stats() {
    return Object.freeze({
      time: this.time,
      revision: this.#revision,
      entries: this.#live.size,
      ...this.#live.counts,
      subscriptions: this.#subscriptions.size,
      bridges: this.#bridges.size,
      disposed: this.#disposed,
    })
  }
  #open() {
    check(!this.#disposed, '/shared', 'shared channels are disposed')
  }
  send(...[key, input]: Send<C>) {
    this.#open()
    const draft = (this.#pending ??= this.#live.next(this.#live.now))
    return draft.send(key, input)
  }
  read<K extends SharedName<C>>(channel: K): readonly ChannelMessage<C[K]['fields']>[] {
    this.#open()
    check(Object.hasOwn(this.#snapshot, channel), child('/data/channels', channel), 'undeclared channel')
    return this.#snapshot[channel] as readonly ChannelMessage<C[K]['fields']>[]
  }
  subscribe<K extends SharedName<C>>(
    channel: K,
    options: SharedSubscriptionOptions = {},
  ): SharedSubscription<C[K]['fields']> {
    const initial = this.read(channel)
    type Row = ChannelMessage<C[K]['fields']>
    const { replay = true, onRelease } = options
    check(typeof replay === 'boolean', '/shared/replay', 'expected a boolean')
    check(
      onRelease === undefined || typeof onRelease === 'function',
      '/shared/onRelease',
      'expected a callback',
    )
    // Channels.next retains the same frozen row objects. Weak keys allow expiry
    // and ID reuse, even when an individual subscriber skips many frames.
    const seen = new WeakSet<Row>(replay ? [] : initial)
    let busy = false,
      completed = replay ? -1 : this.#revision
    const token = lease(() => {
      this.#subscriptions.delete(token)
      onRelease?.()
    })
    const consume = (visit: (message: Row) => void) => {
      check(token.active && !busy, '/shared/subscription', 'inactive or recursive delivery')
      if (completed === this.#revision) return 0
      const frame = this.read(channel)
      let count = 0
      busy = true
      this.#reading++
      try {
        for (const row of frame) {
          if (!token.active) break
          if (seen.has(row)) continue
          visit(row)
          seen.add(row)
          count++
        }
        completed = this.#revision
      } finally {
        busy = false
        this.#reading--
      }
      return count
    }
    this.#subscriptions.add(token)
    return Object.freeze({
      get active() {
        return token.active
      },
      release: token.release,
      consume,
      pull() {
        const rows: Row[] = []
        consume(row => rows.push(row))
        return Object.freeze(rows)
      },
    })
  }

  /** Copy local publications without owning the producer or sharing mutable rows.
   * The source names a play. Message IDs include original source, ID and world tick. */
  bridge<D extends EffectDefinition>(
    handle: EffectInstance<D>,
    options: SharedBridgeOptions<C, NoInfer<D>>,
  ): SharedLease {
    const { channel, source, local } = options,
      path = '/shared/bridge'
    this.read(channel)
    name(source, path + '/source')
    const localChannels = handle.program.data?.channels
    const data = handle.data
    check(
      data && !data.stats.disposed && localChannels && Object.hasOwn(localChannels, local),
      path + '/local',
      'expected a live producer and a declared channel',
    )
    const actual = localChannels[local].fields,
      target = this.layout[channel].fields
    check(
      Object.keys(actual).length === Object.keys(target).length &&
        Object.keys(actual).every(k => actual[k] === target[k]),
      path + '/channel',
      'local and shared columns must match',
    )
    const start =
      options.start === undefined
        ? Math.max(0, this.#live.now - micros(handle.time, path + '/time'))
        : micros(options.start, path + '/start')
    const key = JSON.stringify([channel, source, local])
    check(!this.#bridges.has(key), path + '/source', 'producer already attached')
    const token = lease(() => this.#bridges.delete(key))
    const seen = new WeakSet<ChannelMessage>()
    this.#bridges.set(key, {
      lease: token,
      capture(draft, commit) {
        if (data.stats.disposed) {
          commit.push(token.release)
          return
        }
        const captured: ChannelMessage[] = []
        for (const row of data.read(local)) {
          if (seen.has(row)) continue
          const at = start + micros(row.time, path + '/time')
          check(Number.isSafeInteger(at), path + '/time', 'world time exceeds the microsecond range')
          const id = JSON.stringify([local, row.source, row.id, at])
          draft.send(channel, { id, source, time: at / 1e6, data: row.data }, true)
          captured.push(row)
        }
        if (captured.length)
          commit.push(() => {
            for (const row of captured) seen.add(row)
          })
      },
    })
    return token
  }

  advance(time = this.time) {
    this.#open()
    check(!this.#reading, '/shared', 'cannot publish during delivery')
    const now = micros(time, '/shared/time')
    check(now >= this.#live.now, '/shared/time', 'cannot rewind shared channels')
    const draft = (this.#pending ?? this.#live).next(now)
    // Bridge overflow must not consume a producer cursor or expose a partial frame.
    const commit: (() => void)[] = []
    for (const bridge of this.#bridges.values()) bridge.capture(draft, commit)
    this.#snapshot = draft.snapshot()
    this.#live = draft
    this.#pending = undefined
    this.#revision++
    for (const action of commit) action()
  }
  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#pending = undefined
    this.#live.dispose()
    this.#snapshot = this.#live.snapshot()
    for (const bridge of this.#bridges.values()) bridge.lease.release()
    const errors: unknown[] = []
    for (const token of this.#subscriptions)
      try {
        token.release()
      } catch (e) {
        errors.push(e)
      }
    if (errors.length) throw new AggregateError(errors, 'Shared channel cleanup failed')
  }
}
