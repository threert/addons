import type { DataPlan } from '../data/plan.ts'
import type { DataAccess, DataType } from '../data/types.ts'

export const inputLayout = Symbol('planned table and channel reads')
export const inputSnapshot = Symbol('authored input snapshot')
export type PoolInputLayout = Pick<DataPlan, 'tables' | 'channels'> & { readonly plan: PoolInputPlan }

interface Column {
  readonly name: string
  readonly type: DataType
  readonly lane: number
}
export interface InputTable {
  readonly name: string
  /** Word offset in the input suffix. Indexed tables begin with the actual row count. */
  readonly offset: number
  readonly stride: number
  readonly capacity: number
  readonly columns: readonly Column[]
  /** Constant references use only the listed rows, in first-use order. */
  readonly rows?: readonly number[]
}
export interface HostRead {
  readonly name: string
  readonly column: string
  readonly source?: string
  readonly type: DataType
}
export interface PoolInputPlan {
  readonly tables: readonly InputTable[]
  readonly channels: readonly HostRead[]
  readonly words: number
  readonly batch: boolean
}

export function planInputs(accesses: readonly DataAccess[] | undefined, device: boolean, maxRows = 256) {
  const tables = new Map<
    string,
    { columns: Map<string, Column>; rows: Set<number>; stride: number; dynamic: boolean }
  >()
  const reads = new Map<string, HostRead>()
  let batch = false
  for (const a of accesses ?? []) {
    if (a.mode !== 'read') continue
    const { name, type, source } = a,
      column = a.column!
    if (!device && a.kind === 'channel') {
      const key = JSON.stringify([name, column, source])
      if (!reads.has(key)) reads.set(key, Object.freeze({ name, column, type, ...(source && { source }) }))
    }
    if (a.kind !== 'table') continue
    let entry = tables.get(name)
    if (!entry) {
      entry = { columns: new Map(), rows: new Set(), stride: 0, dynamic: false }
      tables.set(name, entry)
    }
    if (!entry.columns.has(column)) {
      entry.columns.set(column, Object.freeze({ name: column, type, lane: entry.stride }))
      entry.stride += type === 'vec3' ? 3 : 1
    }
    if (typeof a.row === 'number') entry.rows.add(a.row)
    else entry.dynamic = true
    if (a.row === 'batch') batch = true
  }
  if (!tables.size && !reads.size) return {}
  const channels = Object.freeze([...reads.values()])
  let words = 4 * channels.length,
    issue: string | undefined
  const layouts: InputTable[] = []
  for (const [name, { columns, rows, stride, dynamic }] of tables) {
    const capacity = dynamic ? maxRows : rows.size
    if (capacity > maxRows || (dynamic && [...rows].some(i => i >= maxRows)))
      issue = 'table ' + name + ' requires more rows than maxTableRows permits'
    layouts.push(
      Object.freeze({
        name,
        offset: words,
        stride,
        capacity,
        columns: Object.freeze([...columns.values()]),
        ...(!dynamic && { rows: Object.freeze([...rows]) }),
      }),
    )
    words += Math.ceil((capacity * stride + Number(dynamic)) / 4) * 4
  }
  const plan: PoolInputPlan = Object.freeze({ words, batch, tables: Object.freeze(layouts), channels })
  return { plan, issue }
}
