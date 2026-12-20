import { check } from '../error.ts'
import type { EmitterProfile } from '../model.ts'
import { maxOutputs } from '../renderers/index.ts'
import { validateLod } from '../renderers/selection.ts'
import { id, record } from '../source.ts'
import type { ParticleSort } from '../types.ts'
import { sortBlock } from './index.ts'

/** One member of a mesh selection group. Each view keeps its own sort and
 * indirect draw. All members must use the same grant and selection rule. */
export type PoolMeshSelection =
  | { readonly by: 'attribute'; readonly attribute: string; readonly index: number; readonly count: number }
  | {
      readonly by: 'projectedSize'
      readonly radius: number
      readonly thresholds: readonly number[]
      readonly index: number
    }

export function meshSelectionOf(profile: EmitterProfile, name: string): PoolMeshSelection | undefined {
  const rule = profile.meshSelection
  if (!rule) return
  const index = rule.outputs.indexOf(name)
  if (index < 0) return
  return Object.freeze(
    rule.by === 'attribute'
      ? { by: rule.by, attribute: rule.attribute, index, count: rule.outputs.length }
      : { by: rule.by, radius: rule.radius, index, thresholds: Object.freeze([...rule.thresholds]) },
  )
}

function validateSelection(value: PoolMeshSelection, p: string) {
  record(value, p)
  check(
    value.by === 'attribute' || value.by === 'projectedSize',
    p + '/by',
    'expected attribute or projectedSize',
  )
  let count: number
  if (value.by === 'attribute') {
    record(value, p, ['by', 'index', 'attribute', 'count'])
    id(value.attribute, p + '/attribute')
    count = value.count
    check(
      Number.isInteger(count) && count >= 2 && count <= maxOutputs,
      p + '/count',
      'expected 2 to ' + maxOutputs + ' meshes',
    )
  } else {
    record(value, p, ['by', 'index', 'radius', 'thresholds'])
    count = validateLod(value.radius, value.thresholds, p)
  }
  check(
    Number.isInteger(value.index) && value.index >= 0 && value.index < count,
    p + '/index',
    'expected a valid mesh index',
  )
}

export interface PoolOrderPolicy {
  /** Five drawIndexedIndirect words, otherwise four drawIndirect words. */
  readonly indexed: boolean
  readonly sort?: ParticleSort
  readonly selection?: PoolMeshSelection
  /** Optional conservative world-space radius for native single-view culling.
   * A value of zero tests the center. Omit it to keep the entire grant. */
  readonly radius?: number
}

// All offsets fit the 256-byte dynamic uniform alignment guaranteed by WebGPU.
export const mergeStride = 256
export function selectionSchedule(count: number) {
  const blocks = Math.ceil(count / 64)
  return { blocks, dispatches: blocks === 1 ? 1 : 3, workgroups: blocks === 1 ? 1 : 2 * blocks + 1 }
}
export function poolOrderSchedule(count: number) {
  const power = Math.ceil(Math.log2(count)),
    padded = 2 ** power
  const levels = Math.max(0, power - Math.log2(sortBlock))
  const merges = (levels * (levels + 3)) / 2
  const tiles = Math.ceil(padded / sortBlock),
    gather = Math.ceil(count / (sortBlock / 2))
  return { padded, tiles, gather, merges, dispatches: merges + 2, workgroups: (merges + 1) * tiles + gather }
}

/** Additional allocations for one draw, excluding the pool's original state
 * and indirect header. Dispatch and upload counts are full-capacity bounds. */
export function poolOrderCost(capacity: number, policy: PoolOrderPolicy) {
  const p = '/poolOrder'
  check(
    Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= 1 << 20,
    p + '/capacity',
    'expected 1 to 1048576 particles',
  )
  record(policy as unknown, p, ['indexed', 'sort', 'radius', 'selection'])
  const { indexed, sort, radius, selection } = policy
  check(typeof indexed === 'boolean', p + '/indexed', 'expected a boolean')
  if (radius !== undefined)
    check(
      typeof radius === 'number' && radius >= 0 && Number.isFinite(Math.fround(radius)),
      p + '/radius',
      'expected a finite nonnegative world radius',
    )
  if (sort !== undefined) {
    const at = p + '/sort'
    record(sort, at, ['by', 'order', 'attribute'])
    check(
      sort.by === 'depth' || sort.by === 'distance' || sort.by === 'attribute',
      at + '/by',
      'expected depth, distance or attribute',
    )
    if (sort.by === 'attribute') id(sort.attribute, at + '/attribute')
    else check(!('attribute' in sort), at + '/attribute', 'attribute requires an attribute sort')
    if ('order' in sort)
      check(
        sort.order === 'ascending' || sort.order === 'descending',
        at + '/order',
        'expected ascending or descending',
      )
  }
  if (selection !== undefined) {
    check(indexed, p + '/indexed', 'mesh selection requires an indexed mesh')
    validateSelection(selection, p + '/selection')
  }
  const mapped = !!sort || radius !== undefined || !!selection
  const config = mapped ? 64 + (radius === undefined ? 0 : 96) + (selection ? 32 : 0) : 16
  const buffers = [indexed ? 20 : 16, config]
  let dispatches = 1,
    workgroups = 1,
    workgroupStorage = 0
  if (selection && !sort) {
    const schedule = selectionSchedule(capacity)
    buffers.push(capacity * 4, schedule.blocks * 16)
    dispatches = schedule.dispatches
    workgroups = schedule.workgroups
    workgroupStorage = 64 * 4
  } else if (mapped) {
    const schedule = poolOrderSchedule(capacity)
    buffers.push(capacity * 4, schedule.padded * 8, mergeStride * Math.max(0, schedule.merges - 1) + 8)
    dispatches = schedule.dispatches
    workgroups = schedule.workgroups
    workgroupStorage = 8 * sortBlock
  }
  return Object.freeze({
    buffers: Object.freeze(buffers),
    deviceBytes: buffers.reduce((sum, size) => sum + size, 0),
    uploadedBytes: config,
    dispatches,
    workgroups,
    storageBuffers: mapped ? 5 : 2,
    workgroupStorage,
  })
}
