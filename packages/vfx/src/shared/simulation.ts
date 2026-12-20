import { micros, vec } from '../data/values.ts'
import { check } from '../error.ts'
import { id } from '../source.ts'
import type {
  ChannelMessage,
  DataShape,
  EffectDefinition,
  EffectFrame,
  EffectInstance,
  EventArgs,
  EventInfo,
  Vec3,
} from '../types.ts'
import type { SharedChannels, SharedLayout, SharedName, SharedSubscription } from './channels.ts'

type VectorKey<F extends DataShape> = string extends keyof F
  ? string
  : {
      [K in keyof F]: F[K] extends 'vec3' ? K : never
    }[keyof F] &
      string
type Trigger<A> = A extends [infer N extends string, infer I]
  ? I extends { sourceEventId: string }
    ? never
    : N
  : never
type Payload<A, N> = A extends [infer K, infer I extends EventInfo]
  ? N extends K
    ? NonNullable<I['data']>
    : never
  : never

export interface SharedCell {
  readonly key: string
  /** Signed integer coordinates. Cells are half open, including at negative positions. */
  readonly index: Vec3
  /** Corner of the cell with minimum coordinates. Hit positions stay in world space. */
  readonly origin: Vec3
}
export interface SharedPartition<F extends DataShape = DataShape> {
  readonly field: VectorKey<F>
  readonly cellSize: number
  readonly capacity: number
}
export interface SharedSimulationOptions<
  C extends SharedLayout,
  K extends SharedName<C>,
  D extends EffectDefinition,
  S extends Trigger<EventArgs<D>>,
> {
  readonly channel: K
  /** Return a new play owned only by this router. The host advances its world once. */
  readonly play: (cell: SharedCell) => EffectInstance<D>
  readonly signal: S
  readonly map: (row: ChannelMessage<C[K]['fields']>) => Payload<EventArgs<NoInfer<D>>, NoInfer<S>>
  readonly partition?: SharedPartition<C[K]['fields']>
  /** Seconds of observed inactivity after the last job has ended. Defaults to 0.25. */
  readonly idleSeconds?: number
  /** Includes scheduled and active events. Defaults to the player's limit of 4096. */
  readonly maxEventsPerInstance?: number
  readonly replay?: boolean
}
type Resident<D extends EffectDefinition> = { handle: EffectInstance<D>; idleSince?: number }
const single: SharedCell = Object.freeze({ key: '0,0,0', index: vec(0, 0, 0), origin: vec(0, 0, 0) })
const owners = new WeakSet<object>()

function locate(partition: SharedPartition | undefined, row: ChannelMessage): SharedCell {
  if (!partition) return single
  const { cellSize: size, field } = partition
  const p = row.data[field] as Vec3
  const index = vec(Math.floor(p[0] / size), Math.floor(p[1] / size), Math.floor(p[2] / size))
  check(index.every(Number.isSafeInteger), '/shared/partition', 'cell index exceeds the integer range')
  const origin = vec(index[0] * size, index[1] * size, index[2] * size)
  return Object.freeze({ key: index.join(','), index, origin })
}
function sample(frame: EffectFrame, totals: { particleSlots: number; simulated: number }) {
  for (const b of frame.bursts) totals.particleSlots += b.count
  totals.simulated += frame.simulation?.stats.particles ?? 0
  for (const part of frame.parts) sample(part.frame, totals)
}

/** One finite trigger per delivery, with one resident effect by default. The
 * factory can delegate to VfxPlayer.play(program) or VfxRuntime.play(name). */
export class SharedSimulation<
  C extends SharedLayout = SharedLayout,
  K extends SharedName<C> = SharedName<C>,
  D extends EffectDefinition = EffectDefinition,
  S extends Trigger<EventArgs<D>> = Trigger<EventArgs<D>>,
> {
  readonly #options: SharedSimulationOptions<C, K, D, S>
  readonly #subscription: SharedSubscription<C[K]['fields']>
  readonly #cells = new Map<string, Resident<D>>()
  readonly #idle: number
  readonly #limit: number
  readonly #counts = {
    created: 0,
    reclaimed: 0,
    peakInstances: 0,
    dispatched: 0,
    droppedCells: 0,
    droppedEvents: 0,
    particleSlots: 0,
    peakParticleSlots: 0,
    simulated: 0,
    peakSimulated: 0,
  }

  constructor(channels: SharedChannels<C>, options: SharedSimulationOptions<C, K, D, S>) {
    const { channel, partition, signal, play, map, replay } = options
    channels.read(channel)
    id(signal, '/shared/signal')
    check(
      typeof play === 'function' && typeof map === 'function',
      '/shared',
      'expected play and map functions',
    )
    this.#idle = micros(options.idleSeconds === undefined ? 0.25 : options.idleSeconds, '/shared/idleSeconds')
    this.#limit = options.maxEventsPerInstance === undefined ? 4096 : options.maxEventsPerInstance
    check(
      Number.isSafeInteger(this.#limit) && this.#limit > 0 && this.#limit <= 4096,
      '/shared/maxEventsPerInstance',
      'expected an integer from 1 to 4096',
    )
    if (partition !== undefined) {
      const path = '/shared/partition'
      check(
        partition && channels.layout[channel].fields[partition.field] === 'vec3',
        path + '/field',
        'expected a vec3 column',
      )
      check(
        Number.isFinite(partition.cellSize) && partition.cellSize > 0,
        path + '/cellSize',
        'expected a positive size',
      )
      check(
        Number.isSafeInteger(partition.capacity) && partition.capacity > 0,
        path + '/capacity',
        'expected a positive integer',
      )
    }
    this.#options = { ...options, partition: partition && { ...partition } }
    this.#subscription = channels.subscribe(channel, { replay, onRelease: () => this.#close() })
  }
  get stats() {
    return Object.freeze({
      ...this.#counts,
      activeInstances: this.#cells.size,
      disposed: !this.#subscription.active,
    })
  }
  #retire(key: string, entry: Resident<D>) {
    this.#cells.delete(key)
    this.#counts.reclaimed++
    const h = entry.handle
    owners.delete(h)
    if (h.state === 'playing' || h.state === 'draining') h.dispose()
  }
  #close() {
    const errors: unknown[] = []
    for (const [key, entry] of this.#cells)
      try {
        this.#retire(key, entry)
      } catch (e) {
        errors.push(e)
      }
    this.#counts.particleSlots = this.#counts.simulated = 0
    if (errors.length) throw new AggregateError(errors, 'Shared play cleanup failed')
  }
  #deliver(row: ChannelMessage<C[K]['fields']>) {
    const { partition, signal, map, play } = this.#options
    const cell = locate(partition, row)
    let entry = this.#cells.get(cell.key)
    const fresh = !entry
    if (!entry && this.#cells.size >= (partition?.capacity ?? 1)) {
      this.#counts.droppedCells++
      return
    }
    if (entry && (entry.handle.state !== 'playing' || entry.handle.eventStats.active >= this.#limit)) {
      this.#counts.droppedEvents++
      return
    }
    const data = map(row)
    check(this.#subscription.active, '/shared', 'disposed during mapping')
    if (!entry) {
      const handle = play(cell)
      check(
        handle?.state === 'playing' && !owners.has(handle),
        '/shared/play',
        'expected a fresh playing instance',
      )
      if (!this.#subscription.active) {
        handle.dispose()
        check(false, '/shared', 'disposed during play creation')
      }
      owners.add(handle)
      entry = { handle }
      this.#cells.set(cell.key, entry)
      this.#counts.created++
      this.#counts.peakInstances = Math.max(this.#counts.peakInstances, this.#cells.size)
    }
    const n = this.#counts.dispatched + 1
    try {
      // A retained message is delivered now. Never rewind a local play clock.
      const args: [string, EventInfo] = [signal, { id: 'shared' + n.toString(36), data }]
      const accepted = entry.handle.sendEvent(...(args as EventArgs<D>))
      check(accepted, '/shared/play', 'resident event ID already in use')
      entry.idleSince = undefined
      this.#counts.dispatched = n
    } catch (error) {
      if (fresh) this.#retire(cell.key, entry)
      throw error
    }
  }
  /** Before host update. A second dispatch of the same committed rows is a no-op. */
  dispatch() {
    this.collect()
    const prior = this.#counts.dispatched
    this.#subscription.consume(row => this.#deliver(row))
    return this.#counts.dispatched - prior
  }
  /** After host update. Counts slots and live simulated particles, including parts. */
  collect() {
    check(this.#subscription.active, '/shared', 'shared simulation is disposed')
    const totals = { particleSlots: 0, simulated: 0 }
    for (const [key, entry] of this.#cells) {
      const h = entry.handle
      if (h.state === 'disposed' || h.state === 'stopped') {
        this.#retire(key, entry)
        continue
      }
      if (h.hasWork || h.state === 'draining') entry.idleSince = undefined
      else {
        const now = micros(h.time, '/shared/time')
        entry.idleSince ??= now
        if (now - entry.idleSince >= this.#idle) {
          this.#retire(key, entry)
          continue
        }
      }
      sample(h.frame, totals)
    }
    const c = this.#counts
    c.particleSlots = totals.particleSlots
    c.simulated = totals.simulated
    c.peakParticleSlots = Math.max(c.peakParticleSlots, c.particleSlots)
    c.peakSimulated = Math.max(c.peakSimulated, c.simulated)
    return this.stats
  }
  dispose() {
    this.#subscription.release()
  }
}
