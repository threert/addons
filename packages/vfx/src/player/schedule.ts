import { autoId, closingSources } from '../compiler.ts'
import { check, child } from '../error.ts'
import { EventLog, type Closing, type Occurrence as Event, type Submission } from '../event-log.ts'
import type { HistoryCursor } from '../history.ts'
import type {
  ArcSample,
  BurstSample,
  CompiledPart,
  CompiledTrack,
  EffectDefinition,
  EffectProgram,
  LightSample,
  MeshSample,
  RibbonSample,
  Value,
} from '../types.ts'
import { parameterValue } from '../validate.ts'
import type { Instance } from './instance.ts'

type Window = RibbonSample | ArcSample | LightSample | MeshSample

export interface Subplay {
  part: CompiledPart
  event: Event
  start: number
  id: string
  schedule?: Schedule
  child?: Instance<EffectDefinition>
  ended?: number
}
export interface Job {
  track: CompiledTrack
  event: Event
  start: number
  prefix: string
  last?: Window
  origins?: Map<number, Pick<BurstSample, 'position' | 'transform'>>
  histories?: Map<number, HistoryCursor>
  /** Only kill-on-contact streams need sparse early retirement. */
  early?: { first: number; ends: Map<number, number>; remaining: number }
  ended?: number
  released?: boolean
}
// A safe start does not guarantee a representable end. Check the complete
// finite span before accepting an event that might also close another job.
function fitsClock(track: CompiledTrack, at: number, deadline: number) {
  const { startUs, periodUs, lifeUs, durationUs, tailUs } = track
  const start = at + startUs
  if (!Number.isSafeInteger(start)) return false
  if (durationUs !== Infinity && !Number.isSafeInteger(start + durationUs)) return false
  if (track.rule.kind === 'window')
    return Number.isSafeInteger(start + (durationUs === Infinity ? 0 : durationUs) + tailUs)
  const length = Math.min(durationUs, deadline - start)
  const last =
    periodUs && length > 0 && Number.isFinite(length) ? Math.floor((length - 1) / periodUs) * periodUs : 0
  return Number.isSafeInteger(start + last + lifeUs)
}

// Scheduling does not require a live output or sampled bindings. A delayed
// child can therefore validate and reserve a paired occurrence at send time.
interface Delivery {
  event: Event
  waits: number
  closed: number
  paired: boolean
  commit: () => void
}

export function releaseTime(job: Subplay, stop = Infinity) {
  for (const name of job.part.until) stop = Math.min(stop, job.event.ends.get(name) ?? Infinity)
  return stop
}

/** Owns occurrences and jobs even before a delayed part gets a live instance. */
export class Schedule {
  readonly program: EffectProgram
  readonly events: EventLog
  readonly jobs: Job[] = []
  readonly parts: Subplay[] = []
  #receivers?: Map<string, Set<Subplay>>
  #latest = 0
  #reorder = false
  activated = false
  completed = 0
  constructor(program: EffectProgram, history?: number) {
    this.program = program
    this.events = new EventLog(history)
    if (program.start.length || program.partStarts.length) {
      this.submit({ name: autoId, id: autoId, at: 0, data: {}, signature: '' }, undefined, '')
    }
  }

  submit(input: Submission, source: string | undefined, path: string, onRetire?: Event['onRetire']) {
    const delivery = this.#prepare(input, source, path)
    check(delivery, path + '/sourceEventId', 'expected an earlier matching occurrence')
    if (source !== undefined || closingSources(this.program, input.name).length) {
      check(delivery.paired, path + '/sourceEventId', 'no matching opening occurrence in the active effects')
    }
    this.events.admit(delivery.event, delivery.waits, delivery.closed)
    if (onRetire) delivery.event.onRetire = onRetire
    delivery.commit()
  }

  #prepare(input: Submission, source: string | undefined, path: string): Delivery | undefined {
    const { name, at, data } = input,
      program = this.program
    const closers = program.closing[name]
    let closing: Closing | undefined
    if (closers) {
      const target = closers.some(k => k !== autoId) ? (source ?? autoId) : autoId
      const trigger = this.events.trigger(target)
      // A later activation of the same part may not have received the opening.
      if (!trigger || !closers.includes(trigger.name) || trigger.at > at) return
      check(!trigger.ends.has(name), path + '/sourceEventId', 'already closed')
      const opened = trigger.name === autoId ? program.start : (program.listeners[trigger.name] ?? [])
      const children =
        trigger.name === autoId ? program.partStarts : (program.partListeners[trigger.name] ?? [])
      let count = 0
      for (const part of children)
        if (part.until.includes(name)) {
          check(
            !part.until.some(s => trigger.ends.has(s)),
            path + '/sourceEventId',
            'another signal already closed this part',
          )
          check(
            part.maxTailUs === Infinity || Number.isSafeInteger(at + part.maxTailUs),
            path + '/time',
            'child tail exceeds the clock range',
          )
          count++
        }
      for (const t of opened)
        if (t.rule.until === name) {
          check(Number.isSafeInteger(at + t.tailUs), path + '/time', 'tail exceeds the clock range')
          count++
        }
      closing = { trigger, count }
    }

    const tracks = name === autoId ? program.start : (program.listeners[name] ?? [])
    const children = name === autoId ? program.partStarts : (program.partListeners[name] ?? [])
    const event: Event = {
      ...input,
      ends: new Map(),
      refs: tracks.length + children.length,
      notBefore: at,
      order: 0,
    }
    const additions: Subplay[] = []
    let waits = 0
    for (const track of tracks) {
      check(fitsClock(track, at, program.durationUs), path + '/time', 'track exceeds the clock range')
      if (track.rule.until) waits++
    }
    for (const part of children) {
      const start = at + part.startUs
      check(
        Number.isSafeInteger(start) &&
          (!Number.isFinite(part.program.durationUs) ||
            Number.isSafeInteger(start + part.program.durationUs)),
        path + '/time',
        'child time exceeds the clock range',
      )
      for (const [key, v] of Object.entries(part.rule.parameters ?? {}))
        if (typeof v === 'object' && 'event' in v) {
          parameterValue(part.program.definition.params![key], data[v.event], child(path + '/data', v.event))
        }
      additions.push({ part, event, start, id: event.id + '/' + part.key })
      if (part.until.length) waits++
    }
    event.refs += waits

    // Validate all recipients before mutating any event log. A reference
    // follows each delivery until the last matching nested job has retired.
    let closed = closing?.count ?? 0,
      paired = closing?.trigger.id === (source ?? autoId)
    const deliveries: { job: Subplay; queue: Schedule; delivery: Delivery }[] = []
    if (program.forwarded[name]) {
      const forward = (job: Subplay) => {
        const { part, start } = job,
          route = part.rule.signals
        if (!route || !Object.hasOwn(route, name)) return
        if (at < start || at >= releaseTime(job) || at >= start + part.program.durationUs) return
        if (job.event === closing?.trigger && part.until.includes(name)) return
        const signal = route[name],
          fields = part.program.definition.signals![signal]
        const values: Record<string, Value> = Object.create(null)
        for (const key of Object.keys(fields)) values[key] = data[key]
        const queue = job.schedule ?? new Schedule(part.program, 0)
        const delivery = queue.#prepare(
          { name: signal, id: input.id, at: at - start, data: values, signature: '', tail: input.tail },
          source,
          path,
        )
        if (!delivery) return
        event.refs++
        delivery.event.onRetire = end =>
          this.events.release(event, 1, end === undefined ? undefined : start + end)
        waits += delivery.waits
        closed += delivery.closed
        paired ||= delivery.paired
        deliveries.push({ job, queue, delivery })
      }
      for (const key of program.forwarded[name]) {
        const recipients = this.#receivers?.get(key)
        if (recipients) for (const job of recipients) forward(job)
      }
      for (const job of additions) forward(job)
    }

    const commit = () => {
      this.events.open(event, closing)
      if (event.onRetire) {
        if (at < this.#latest) this.#reorder = true
        else this.#latest = at
      }
      if (tracks.length || children.length) this.activated = true
      for (const job of additions) {
        this.parts.push(job)
        if (job.part.rule.signals) {
          const index = (this.#receivers ??= new Map())
          const key = job.part.key
          if (!index.has(key)) index.set(key, new Set())
          index.get(key)!.add(job)
        }
      }
      for (const track of tracks)
        this.jobs.push({
          track,
          event,
          start: at + track.startUs,
          prefix: event.id + '/' + track.key + '/',
        })
      for (const item of deliveries) {
        item.job.schedule = item.queue
        item.delivery.commit()
      }
    }
    return { event, waits, closed, paired, commit }
  }

  // A host may queue future messages in any order. Preserve chronological
  // delivery in children, with the submission order breaking ties.
  order() {
    if (!this.#reorder) return
    this.jobs.sort((a, b) => a.event.at - b.event.at)
    this.parts.sort((a, b) => a.event.at - b.event.at)
    this.#reorder = false
  }
  retire(job: Job | Subplay, now: number) {
    const end = job.ended ?? now
    this.completed = Math.max(this.completed, end)
    this.events.release(job.event, 1, end)
  }
  disposePart(job: Subplay) {
    this.#receivers?.get(job.part.key)?.delete(job)
    if (job.child) job.child.dispose()
    else job.schedule?.dispose()
  }
  dispose() {
    this.events.clear()
    for (const job of this.parts) this.disposePart(job)
    this.parts.length = this.jobs.length = 0
  }
}
