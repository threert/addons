import { check, child, EffectError, fail } from '../error.ts'
import { freeze, id, record, snapshot } from '../source.ts'
import type {
  PlannedSimulationStage,
  SimulationStages,
  SimulationStagePlan,
  StageAllocation,
  StageHazard,
  StagePort,
} from './types.ts'
export type * from './types.ts'

const maxCells = 1 << 24
function count(value: unknown, pointer: string, max: number): asserts value is number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max,
    pointer,
    'expected an integer from 1 to ' + max,
  )
}
function identifier(value: unknown, pointer: string): asserts value is string {
  id(value, pointer)
  check(!Object.hasOwn(Object.prototype, value), pointer, 'reserved identifier')
}
function allocation(value: unknown, pointer: string): StageAllocation {
  record(value, pointer)
  const { kind, format } = value
  check(kind === 'buffer' || kind === 'grid', pointer + '/kind', 'expected buffer or grid')
  check(
    format === 'f32' || format === 'u32' || format === 'i32',
    pointer + '/format',
    'expected f32, u32 or i32',
  )
  if (kind === 'buffer') {
    record(value, pointer, ['kind', 'length', 'format'])
    const { length } = value
    count(length, pointer + '/length', maxCells)
    return { domain: 'buffer', format, size: [length, 1, 1], length, banks: 1, bytesPerBank: length * 4 }
  }
  record(value, pointer, ['kind', 'size', 'format'])
  const p = pointer + '/size',
    size = value.size
  check(
    Array.isArray(size) && (size.length === 2 || size.length === 3),
    p,
    'expected grid dimensions [x,y] or [x,y,z]',
  )
  let length = 1
  for (const [i, n] of size.entries()) {
    count(n, child(p, i), maxCells)
    length *= n
    check(length <= maxCells, p, 'grid exceeds ' + maxCells + ' cells')
  }
  return {
    domain: size.length === 2 ? 'grid2d' : 'grid3d',
    format,
    size: [size[0], size[1], size[2] ?? 1],
    length,
    banks: 1,
    bytesPerBank: length * 4,
  }
}

/** Snapshot a JSON stage sequence. A recurrent read of its own output starts
 * at zero, then uses the previous frame. Other reads require an earlier producer.
 * The submitted order is never changed. Dependencies are reported per resource. */
export function planSimulationStages(stages: SimulationStages, pointer = '/stages'): SimulationStagePlan {
  record(stages as unknown, pointer, ['resources', 'sequence'])
  let source: SimulationStages
  try {
    source = snapshot(stages) as unknown as SimulationStages
  } catch (error) {
    if (error instanceof EffectError) fail(pointer + error.pointer, error.expected)
    throw error
  }
  const r = pointer + '/resources',
    s = pointer + '/sequence'
  record(source.resources as unknown, r)
  const resources: Record<string, StageAllocation> = Object.create(null)
  check(Object.keys(source.resources).length <= 64, r, 'expected at most 64 stage resources')
  for (const [key, value] of Object.entries(source.resources)) {
    const p = child(r, key)
    identifier(key, p)
    check(key !== 'particles', p, 'particles belongs to the owning emitter')
    resources[key] = allocation(value, p)
  }
  function reference(key: unknown, path: string): asserts key is string {
    identifier(key, path)
    check(key === 'particles' || Object.hasOwn(resources, key), path, 'unknown stage resource ' + key)
  }
  function names(keys: unknown, path: string, min = 0): string[] {
    check(
      Array.isArray(keys) && keys.length >= min && keys.length <= 8,
      path,
      'expected ' + min + ' to 8 resource names',
    )
    const list: string[] = []
    for (const [i, key] of keys.entries()) {
      reference(key, child(path, i))
      check(!list.includes(key), child(path, i), 'duplicate resource ' + key)
      list.push(key)
    }
    return list
  }
  function port(key: string): StagePort {
    const a = resources[key]
    return key === 'particles' ? key : `${a.domain}:${a.format}`
  }
  const ids = new Set<string>(),
    writers = new Map<string, string>(),
    readers = new Map<string, string[]>()
  const registrations = new Map<string, string>()
  const sequence: PlannedSimulationStage[] = [],
    hazards: StageHazard[] = []
  let dispatches = 0
  check(
    Array.isArray(source.sequence) && source.sequence.length >= 1 && source.sequence.length <= 64,
    s,
    'expected 1 to 64 stages',
  )
  for (const [i, x] of source.sequence.entries()) {
    const p = child(s, i)
    record(x as unknown, p, ['id', 'kernel', 'iterate', 'reads', 'writes', 'iterations', 'clear'])
    const { id: stage, kernel, iterate, iterations = 1 } = x
    identifier(stage, p + '/id')
    check(!ids.has(stage), p + '/id', 'duplicate stage id ' + stage)
    ids.add(stage)
    identifier(kernel, p + '/kernel')
    reference(iterate, p + '/iterate')
    count(iterations, p + '/iterations', 64)
    dispatches += iterations
    check(dispatches <= 256, p + '/iterations', 'stage sequence exceeds 256 dispatches')
    const reads = names(x.reads === undefined ? [] : x.reads, p + '/reads')
    const writes = names(x.writes, p + '/writes', 1)
    const clear = names(x.clear === undefined ? [] : x.clear, p + '/clear')
    check(
      reads.includes(iterate) || writes.includes(iterate),
      p + '/iterate',
      'iteration domain must be read or written',
    )
    if (iterate === 'particles')
      check(reads.includes('particles'), p + '/reads', 'particle iteration requires a particle read')
    const particleWrite = writes.indexOf('particles')
    check(
      particleWrite < 0 || iterate === 'particles',
      child(p + '/writes', particleWrite),
      'only the owning particle invocation can write its row',
    )
    // One fault counter block, an optional live count and one shared particle row binding.
    const storageBindings =
      1 + reads.length + writes.length + Number(reads.includes('particles')) - Number(particleWrite >= 0)
    check(storageBindings <= 8, p, 'expected at most eight storage bindings including counters')
    for (const [j, key] of clear.entries()) {
      check(
        key !== 'particles' && writes.includes(key),
        child(p + '/clear', j),
        'only named stage outputs can be cleared',
      )
    }

    const pingPong: string[] = []
    for (const [j, key] of reads.entries()) {
      const from = writers.get(key)
      const overlap = writes.includes(key)
      check(
        key === 'particles' || from !== undefined || overlap,
        child(p + '/reads', j),
        'read before first write to ' + key,
      )
      if (from !== undefined) hazards.push({ resource: key, kind: 'RAW', from, to: stage })
      if (!overlap) {
        const pending = readers.get(key) ?? []
        pending.push(stage)
        readers.set(key, pending)
      } else if (key !== 'particles') {
        resources[key] = { ...resources[key], banks: 2 }
        pingPong.push(key)
      }
    }
    for (const key of writes) {
      const from = writers.get(key)
      if (from !== undefined) hazards.push({ resource: key, kind: 'WAW', from, to: stage })
      for (const prior of readers.get(key) ?? [])
        hazards.push({ resource: key, kind: 'WAR', from: prior, to: stage })
      readers.delete(key)
      writers.set(key, stage)
    }
    const domain = iterate === 'particles' ? iterate : resources[iterate].domain
    const signature = { iterate: domain, reads: reads.map(port), writes: writes.map(port) } as const
    const contract = JSON.stringify(signature)
    check(
      !registrations.has(kernel) || registrations.get(kernel) === contract,
      p + '/kernel',
      'kernel port types conflict with earlier use',
    )
    registrations.set(kernel, contract)
    sequence.push({
      id: stage,
      kernel,
      iterate,
      reads,
      writes,
      clear,
      iterations,
      pointer: p,
      storageBindings,
      pingPong,
      signature,
    })
  }
  let storageBytes = 0
  for (const [key, a] of Object.entries(resources)) {
    check(writers.has(key), child(r, key), 'stage resource has no producer')
    storageBytes += a.banks * a.bytesPerBank
    check(
      storageBytes <= 256 * 1024 ** 2,
      child(r, key),
      'stage buffers exceed 256 MiB including ping-pong storage',
    )
  }
  const uploadBytes = 16
  const iterations = Math.max(...sequence.map(stage => stage.iterations))
  const overheadBytes = uploadBytes + 8 * sequence.length + 16 + (iterations - 1) * 256
  return freeze({ resources, sequence, hazards, dispatches, storageBytes, overheadBytes, uploadBytes })
}
