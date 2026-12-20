import { check, child } from '../../error.ts'
import type { Value } from '../../types.ts'
import type { DataRow, DataType, ChannelMessage } from '../../data/types.ts'
import type { AuthoredSnapshot } from '../../data/sharing.ts'
import type { InputTable, PoolInputPlan } from '../../execution/inputs.ts'

type Words = Uint32Array<ArrayBuffer>
export interface Patch {
  readonly offset: number
  readonly data: Words
}

function put(u: Words, f: Float32Array, index: number, type: DataType, value: Value) {
  if (typeof value !== 'number') f.set(value, index)
  else if (type === 'uint') u[index] = value
  else f[index] = value
}

// Rows are frozen by the data runtime. Child plays and emitters sharing a table
// can reuse a packed projection, even if their suffix offsets differ.
const packed = new WeakMap<readonly DataRow[], Map<string, Words>>()
function tableRows(table: InputTable, rows: readonly DataRow[]) {
  const path = child('/data/tables', table.name)
  check(rows?.length, path, 'missing bound table rows')
  const count = table.rows?.length ?? rows.length
  check(count <= table.capacity, path, 'indexed table exceeds pool.maxTableRows (' + table.capacity + ')')
  const key = JSON.stringify([table.rows, table.columns])
  let layouts = packed.get(rows)
  if (!layouts) packed.set(rows, (layouts = new Map()))
  const cached = layouts.get(key)
  if (cached) return cached
  const header = Number(!table.rows)
  const u = new Uint32Array(header + count * table.stride),
    f = new Float32Array(u.buffer)
  if (header) u[0] = count
  for (let i = 0; i < count; i++) {
    const n = table.rows?.[i] ?? i
    const row = rows[n]
    check(row, child(path, n), 'row exceeds the bound table')
    for (const c of table.columns) put(u, f, header + i * table.stride + c.lane, c.type, row[c.name])
  }
  layouts.set(key, u)
  return u
}

// The snapshot already applies channel ordering, retention and expiration.
// Resolve each requested sender once per visible queue.
const selected = new WeakMap<readonly ChannelMessage[], Map<string, ChannelMessage | undefined>>()
function latest(messages: readonly ChannelMessage[], source?: string) {
  if (source === undefined) return messages[messages.length - 1]
  let bySource = selected.get(messages)
  if (!bySource) selected.set(messages, (bySource = new Map()))
  if (!bySource.has(source)) {
    let i = messages.length
    while (i > 0 && messages[i - 1].source !== source) i--
    bySource.set(source, messages[i - 1])
  }
  return bySource.get(source)
}

export function inputWriter(plan: PoolInputPlan, baseBytes: number) {
  const u = new Uint32Array(4 * plan.channels.length),
    f = new Float32Array(u.buffer)
  const previous = new Uint32Array(u.length)
  let bound: AuthoredSnapshot['tables'] | undefined,
    dirty = true
  function reset() {
    bound = undefined
    dirty = true
  }
  function prepare(frame: AuthoredSnapshot | undefined) {
    check(frame, '/data', 'expected the play data snapshot for this frame')
    const updates: Patch[] = []
    let bytes = 0
    function patch(word: number, data: Words) {
      updates.push({ offset: baseBytes + 4 * word, data })
      bytes += data.byteLength
    }
    if (frame.tables !== bound)
      for (const table of plan.tables) {
        if (frame.tables[table.name] !== bound?.[table.name])
          patch(table.offset, tableRows(table, frame.tables[table.name]))
      }
    for (const [i, c] of plan.channels.entries()) {
      const messages = frame.channels[c.name]
      check(messages, child('/data/channels', c.name), 'missing retained channel snapshot')
      const message = latest(messages, c.source)
      if (message) put(u, f, i * 4, c.type, message.data[c.column])
      else u.fill(0, i * 4, i * 4 + 3)
      u[i * 4 + 3] = Number(!!message)
    }

    let first = -1
    for (let j = 0; j <= u.length; j += 4) {
      if (
        j < u.length &&
        (dirty ||
          u[j] !== previous[j] ||
          u[j + 1] !== previous[j + 1] ||
          u[j + 2] !== previous[j + 2] ||
          u[j + 3] !== previous[j + 3])
      ) {
        if (first < 0) first = j
      } else if (first >= 0) {
        patch(first, u.subarray(first, j))
        first = -1
      }
    }
    if (!bytes) return
    // An interrupted submission may have written a prefix. A retry must resend
    // all inputs unless the GPU transaction actually committed.
    reset()
    return {
      updates,
      bytes,
      commit() {
        previous.set(u)
        bound = frame.tables
        dirty = false
      },
    }
  }
  return { reset, prepare }
}
