import { check, child } from '../error.ts'
import { record } from '../source.ts'
import type {
  BurstSample,
  EffectDefinition,
  EffectProgram,
  SimulationFrame,
  StepObserver,
  Value,
  Vec3,
} from '../types.ts'
import { Channels } from './channels.ts'
import { createFields } from './fields.ts'
import {
  authoredFrames,
  provider,
  shareFields,
  tableLimits,
  type DataOwner,
  type PartData,
} from './sharing.ts'
import { dict, micros, row, scalar, typed, vec, vector } from './values.ts'
import type { Assignment, Context, DataPlan, EmitterPlan, Tables, Messages } from './plan.ts'
import type {
  DataFrame,
  DataInputs,
  DataRow,
  DataRuntime,
  DataStats,
  FieldView,
  MaterialRow,
  ParticleValues,
} from './types.ts'

const one = vec(1, 1, 1),
  zero = vec(0, 0, 0),
  empty = Object.freeze(dict<Value>())
const noMessages: Messages = Object.freeze({})
// Bound particle expansion and the independent cost of wide attribute layouts.
const maxSlots = 1 << 20
const pathFor = (layer: string) => child('/data/emitters', layer)
// An event ID may be reused after its history is evicted while its channel rows
// are still retained. The start tick distinguishes these separate occurrences.
const particleId = (burst: BurstSample, index: number) =>
  burst.id + '@' + Math.round(burst.start * 1e6) + '/' + index
type FixedRows = { initial: DataRow[]; rows: DataRow[]; time: number }
type Group = {
  burst: BurstSample
  emitter: EmitterPlan
  rows: DataRow[]
  committed?: DataRow[]
  delta: number
  simulated: boolean
}
type Groups = Map<string, Group>

function bindTables(plan: DataPlan, raw: unknown, part?: PartData): Tables {
  record(raw, '/data/tables', Object.keys(plan.tables))
  const tables = dict<readonly DataRow[]>()
  const limits = tableLimits.get(plan)
  for (const [key, schema] of Object.entries(plan.tables)) {
    const p = child('/data/tables', key)
    if (part) {
      const rows = part.parent.tables[key]
      check(rows, p, 'missing inherited data table')
      tables[key] = rows
      continue
    }
    const rows = raw[key]
    check(Object.hasOwn(raw, key) && Array.isArray(rows) && rows.length, p, 'expected a nonempty table')
    const limit = limits?.get(key)
    check(
      limit === undefined || rows.length <= limit,
      p,
      'indexed table exceeds pool.maxTableRows (' + limit + ')',
    )
    tables[key] = Object.freeze(Array.from(rows, (v, i) => row(schema, v, child(p, i))))
  }
  return Object.freeze(tables)
}

// Validate even delayed parts before starting a play. Every branch borrows from
// this root snapshot and repeated child programs need only one bounds check.
function checkTableRows(root: EffectProgram, tables: Tables) {
  const seen = new Set<EffectProgram>()
  function visit(program: EffectProgram, base: string) {
    if (seen.has(program) || !program.data) return
    seen.add(program)
    for (const a of program.data.accesses) {
      if (a.kind === 'table' && typeof a.row === 'number') {
        const path = base + a.pointer.slice(0, -'/table'.length) + '/row'
        check(a.row < tables[a.name].length, path, 'row exceeds the bound table')
      }
    }
    for (const part of Object.values(program.parts)) {
      visit(part.program, child(base + '/parts', part.key) + '/effect')
    }
  }
  visit(root, '')
}

function evaluate(writes: readonly Assignment[], state: Context, init = false): DataRow {
  const values = dict<Value>()
  if (init) state.attributes = values
  for (const w of writes) values[w.name] = typed(w.read(state), w.type, w.path)
  return Object.freeze(values)
}

function snapshot(
  groups: Groups,
  shared: Pick<Context, 'tables' | 'fields' | 'channels' | 'time'>,
  revision: number,
  simulation?: SimulationFrame,
  parameters?: Readonly<Record<string, Value>>,
): DataFrame {
  const { fields, time } = shared
  function particle(burst: BurstSample, index: number, worldPosition?: Vec3): ParticleValues | undefined {
    const group = groups.get(burst.id)
    if (!group) return undefined
    const { burst: sample, emitter, rows, delta } = group
    const path = pathFor(sample.layer)
    check(sample === burst, path, 'burst belongs to a different frame')
    check(Number.isInteger(index) && index >= 0 && index < sample.count, path, 'invalid particle index')
    const pose = simulation?.particle(burst, index)
    if (group.simulated && !pose) return undefined
    worldPosition ??= pose?.position ?? sample.position
    vector(worldPosition, '/position')
    const attributes = rows[index] ?? empty
    const state: Context = {
      ...shared,
      pose,
      burst: sample,
      index,
      position: worldPosition,
      delta,
      attributes,
    }
    const outputs = emitter.outputs
    const gain = outputs.gain?.(state) ?? 1,
      size = outputs.size?.(state) ?? 1
    const tint = outputs.tint?.(state) ?? one,
      offset = outputs.offset?.(state) ?? zero
    check(
      typeof gain === 'number' && gain >= 0 && Number.isFinite(Math.fround(gain)),
      path + '/outputs/gain',
      'expected nonnegative gain',
    )
    check(
      typeof size === 'number' && size >= 0 && Number.isFinite(Math.fround(size)),
      path + '/outputs/size',
      'expected nonnegative size',
    )
    vector(tint, path + '/outputs/tint')
    vector(offset, path + '/outputs/offset')
    const values = { id: particleId(sample, index), attributes, gain, size, tint, offset }
    if (!emitter.materials) return Object.freeze(values)
    const materials = dict<MaterialRow>()
    for (const [name, bindings] of Object.entries(emitter.materials)) {
      const row = dict<MaterialRow[string]>()
      for (const [key, read] of Object.entries(bindings)) {
        if (typeof read === 'function') row[key] = typed(read(state), read.ir.type, read.path)
        else {
          const value = (i: number) => {
            const lane = read.components[i]
            const v = typeof lane === 'function' ? lane(state) : parameters?.[lane.param]
            scalar(v, lane.path)
            return v
          }
          row[key] = Object.freeze([value(0), value(1), value(2), value(3)] as const)
        }
      }
      materials[name] = Object.freeze(row)
    }
    return Object.freeze({ ...values, materials: Object.freeze(materials) })
  }
  const frame = Object.freeze({ revision, time, particle, sample: fields.sample, select: fields.select })
  if (Object.keys(shared.tables).length || Object.keys(shared.channels).length)
    authoredFrames.set(frame, Object.freeze({ tables: shared.tables, channels: shared.channels }))
  return frame
}

type BoundData<D extends EffectDefinition> = DataRuntime<D> & DataOwner
export function createData<D extends EffectDefinition>(
  program: EffectProgram<D>,
  options?: DataInputs,
  part?: PartData,
): BoundData<D> | undefined {
  const plan = program.data
  if (!plan) {
    check(options === undefined, '/data', 'effect has no data declarations')
    return undefined
  }
  const input: DataInputs = options === undefined ? {} : options
  record(input as unknown, '/data', ['tables', 'fields'])
  let tables = bindTables(plan, 'tables' in input ? input.tables : {}, part)
  if (!part && Object.keys(tables).length) checkTableRows(program, tables)
  const declared = program.definition.data?.fields ?? {}
  let world = shareFields(
    createFields(plan.fields, input.fields === undefined ? [] : input.fields),
    declared,
    part,
  )
  let channels = new Channels(plan.channels)
  let groups: Groups = new Map()
  let particles = 0,
    attributes = 0,
    peakParticles = 0,
    revision = 0,
    disposed = false
  let tableRows = Object.values(tables).reduce((n, t) => n + t.length, 0)
  function live() {
    check(!disposed, '/data', 'data runtime is disposed')
  }

  // Motion visits one burst in grid order. Keep the committed row and a
  // preview, never a queue of intermediate poses or frame-size-dependent sums.
  const fixed = Object.values(plan.emitters).some(e => e.updateMode === 'fixed')
  const staged = fixed ? new WeakMap<BurstSample, FixedRows>() : undefined
  function beginSteps(time: number): StepObserver {
    live()
    const now = micros(time, '/time')
    check(now >= channels.now, '/time', 'cannot rewind live data')
    let slots = 0
    return burst => {
      const emitter = plan!.emitters[burst.layer]
      if (emitter?.updateMode !== 'fixed') return
      const path = pathFor(burst.layer)
      const hz = program.simulation!.layers[burst.layer].hz
      slots += burst.count * emitter.init.length
      check(slots <= maxSlots, path, 'too many live particle data slots')
      const prior = groups.get(burst.id)
      const rows = prior?.burst.start === burst.start ? prior.committed!.slice() : []
      const initial: DataRow[] = []
      staged!.set(burst, { initial, rows, time: now })
      let seen = -1
      const state: Context = {
        tables,
        fields: world.at(burst.start),
        channels: noMessages,
        time: burst.start,
        delta: 0,
        position: burst.position,
        burst,
        index: 0,
        attributes: empty,
      }
      return (index, pose) => {
        if (pose.age !== seen) {
          seen = pose.age
          state.time = burst.start + seen
          state.fields = world.at(state.time)
          state.delta = seen === 0 ? 0 : 1 / hz
        }
        state.index = index
        state.pose = pose
        state.position = pose.position
        if (!pose.age) {
          initial[index] = rows[index] = evaluate(emitter.init, state, true)
        } else {
          const priorRow = rows[index]
          check(priorRow, path, 'missing fixed-step birth attributes')
          state.attributes = priorRow
          rows[index] = Object.freeze({ ...priorRow, ...evaluate(emitter.update, state) })
        }
      }
    }
  }

  const api: BoundData<EffectDefinition> = {
    ...(fixed && { beginSteps }),
    [provider]: Object.freeze({
      declared,
      get tables() {
        return tables
      },
      get fields() {
        return world
      },
    }),
    get stats(): DataStats {
      return Object.freeze({
        revision,
        particles,
        attributes,
        peakParticles,
        fieldSources: world.count,
        tableRows,
        channelEntries: channels.size,
        ...channels.counts,
        disposed,
      })
    },
    send(key, message) {
      live()
      return channels.send(key, message)
    },
    read(key) {
      live()
      return channels.read(key)
    },
    table(key) {
      live()
      check(tables[key], child('/data/tables', key), 'undeclared table')
      return tables[key]
    },
    setFields(sources) {
      live()
      world = shareFields(createFields(plan.fields, sources), declared, part)
    },
    advance(time, bursts, simulation, parameters) {
      live()
      const now = micros(time, '/time')
      check(now >= channels.now, '/time', 'cannot rewind live data')
      const next: Groups = new Map(),
        pending = channels.next(now)
      const fields = world.at(time)
      const bornAt = new Map<number, FieldView>([[now, fields]])
      const shared = { tables, fields, channels: noMessages, time: now / 1e6 }
      let count = 0,
        slots = 0
      for (const burst of bursts) {
        const emitter = plan.emitters[burst.layer]
        if (!emitter) continue
        const { id, layer } = burst,
          path = pathFor(layer)
        check(!next.has(id), path, 'duplicate burst identity')
        const prior = groups.get(id)
        const born = micros(burst.start, path)
        check(born <= now && now < micros(burst.end, path), path, 'expected a live burst')
        check(Number.isSafeInteger(burst.count) && burst.count > 0, path, 'invalid particle count')
        count += burst.count
        slots += burst.count * emitter.init.length
        check(count <= maxSlots && slots <= maxSlots, path, 'too many live particle data slots')
        const grid = staged?.get(burst)
        let delta = (now - (prior ? channels.now : born)) / 1e6
        if (emitter.updateMode === 'fixed') {
          check(
            grid?.time === now && simulation?.time === now / 1e6,
            path + '/updateMode',
            'missing matching simulation steps',
          )
          const hz = program.simulation!.layers[layer].hz
          // Subtract all whole grid steps using integer microseconds. Only
          // this remainder belongs to the temporary displayed attributes.
          delta = ((((now - born) % 1e6) * hz) % 1e6) / (1e6 * hz)
        }
        const rows = grid?.rows ?? prior?.rows ?? []
        next.set(id, {
          burst,
          emitter,
          rows,
          delta,
          simulated: !!program.simulation?.layers[layer],
          ...(grid && { committed: rows }),
        })
        const publish = emitter.publish?.on === 'birth' ? emitter.publish : undefined
        if (prior || ((!emitter.init.length || grid) && !publish)) continue
        let initialFields = emitter.birthFields ? bornAt.get(born) : fields
        if (!initialFields) {
          initialFields = world.at(burst.start)
          bornAt.set(born, initialFields)
        }
        const state: Context = {
          ...shared,
          time: burst.start,
          delta: 0,
          fields: initialFields,
          position: burst.position,
          burst,
          index: 0,
          attributes: empty,
        }
        for (let i = 0; i < burst.count; i++) {
          state.index = i
          state.pose = simulation?.birth(burst, i)
          state.position = state.pose?.position ?? burst.position
          if (grid) state.attributes = grid.initial[i]
          else if (emitter.init.length) rows[i] = state.attributes = evaluate(emitter.init, state, true)
          if (publish) {
            const { channel, writes } = publish
            pending.send(
              channel,
              { id: particleId(burst, i), source: layer, time: burst.start, data: evaluate(writes, state) },
              true,
            )
          }
        }
      }
      // A terminal particle may have crossed its entire lifetime this tick.
      // Its event owns the exact position and incoming velocity even when
      // no row remains or its dependent emissions hit their budget.
      if (simulation)
        for (const event of simulation.events) {
          const publish = plan.emitters[event.layer]?.publish
          if (!publish || publish.on === 'birth' || publish.on !== event.kind) continue
          const { channel, writes } = publish
          const { time, burst, index, position } = event
          const state: Context = {
            ...shared,
            time,
            burst,
            index,
            position,
            pose: event,
            attributes: empty,
            delta: 0,
            fields: world.at(time),
          }
          pending.send(
            channel,
            { id: event.id, source: event.layer, time, data: evaluate(writes, state) },
            true,
          )
        }
      // All producers finish before any update or output reads a channel.
      shared.channels = pending.snapshot()
      for (const group of next.values()) {
        const { emitter, delta, burst } = group
        if (!delta || !emitter.update.length) continue
        const state: Context = {
          ...shared,
          position: burst.position,
          burst,
          index: 0,
          delta,
          attributes: empty,
        }
        group.rows = group.rows.map((attributes, index) => {
          state.index = index
          state.pose = simulation?.particle(burst, index)
          if (group.simulated && !state.pose) return attributes
          state.position = state.pose?.position ?? burst.position
          state.attributes = attributes
          const updates = evaluate(emitter.update, state)
          return Object.freeze({ ...attributes, ...updates })
        })
      }
      particles = count
      attributes = slots
      peakParticles = Math.max(peakParticles, count)
      groups = next
      if (staged) for (const { burst } of next.values()) staged.delete(burst)
      channels = pending
      return snapshot(
        next,
        shared,
        ++revision,
        simulation,
        parameters && (Object.isFrozen(parameters) ? parameters : Object.freeze({ ...parameters })),
      )
    },
    dispose() {
      if (disposed) return
      disposed = true
      groups = new Map()
      channels.dispose()
      tables = {}
      world = createFields({}, [])
      tableRows = particles = attributes = 0
    },
  }
  return api as BoundData<D>
}
