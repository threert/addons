import { check } from '../../error.ts'
import type { DataIR } from '../../data/types.ts'
import type { PoolPlan } from '../pool/plan.ts'

// The variable command prefix and permanent field region precede this suffix.
// Device-local channel reads, if present, retain their original trailing slots.
function base(plan: PoolPlan) {
  const device = (plan.channels?.readWords ?? 0) - (plan.channels?.control ? 4 : 0)
  return plan.sizes.input / 4 - device - plan.authoredInputs!.words
}

export function hostChannel(plan: PoolPlan, node: Extract<DataIR, { op: 'channel' }>) {
  const index = plan.authoredInputs?.channels.findIndex(
    x => x.name === node.name && x.source === node.source && x.column === node.column,
  )
  if (index === undefined || index < 0) return
  return base(plan) / 4 + index
}

const word = (n: number) => 'words[' + Math.floor(n / 4) + 'u][' + (n % 4) + 'u]'
export function tableRead(
  plan: PoolPlan,
  node: Extract<DataIR, { op: 'table' }>,
  id: number,
  statements: string[],
) {
  const table = plan.authoredInputs?.tables.find(t => t.name === node.name)
  const column = table?.columns.find(c => c.name === node.column)
  check(table && column, '/pool/tables', 'unplanned table reference')
  const { row } = node
  const header = base(plan) + table.offset
  const first = header + Number(!table.rows) + column.lane
  const key = 'row' + id,
    n = key + 'Count'
  let at: (i: number) => string
  if (typeof row === 'number') {
    const index = table.rows ? table.rows.indexOf(row) : row
    check(index >= 0 && index < table.capacity, '/pool/tables', 'row exceeds its storage reservation')
    at = i => word(first + index * table.stride + i)
  } else {
    // Two limbs keep the timeline occurrence index exact. The row bound
    // of 65536 ensures the modular product and sum fit a u32.
    const index = plan.provenance ? 'p.origin[0]' : 'p.identity.y'
    const offset =
      row === 'particle'
        ? index + '%' + n
        : '((p.tableBatch.y%' + n + ')*((0xffffffffu%' + n + '+1u)%' + n + ')+p.tableBatch.x%' + n + ')%' + n
    statements.push(
      'let ' + n + '=max(1u,' + word(header) + ');',
      'let ' + key + '=' + first + 'u+(' + offset + ')*' + table.stride + 'u;',
    )
    at = i => 'words[(' + key + '+' + i + 'u)/4u][(' + key + '+' + i + 'u)%4u]'
  }
  const lane = (i: number) => 'bitcast<f32>(' + at(i) + ')'
  return node.type === 'vec3'
    ? 'vec3f(' + [0, 1, 2].map(lane).join(',') + ')'
    : node.type === 'uint'
      ? at(0)
      : lane(0)
}
