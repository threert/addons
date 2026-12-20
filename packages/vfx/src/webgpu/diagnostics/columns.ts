import type { PoolPlan } from '../pool/plan.ts'
import { motionFields } from '../pool/motion.ts'
import { pathColumns } from '../../execution/paths.ts'

/** Additional shader columns after user attributes and material input lanes.
 * Offsets and lengths are in 32-bit words relative to one particle. */
export interface AuthoredColumn {
  readonly name: string
  readonly start: number
  readonly length: number
  readonly integer?: boolean
}

export function authoredColumns(
  plan: Pick<
    PoolPlan,
    | 'layout'
    | 'profile'
    | 'poseColumns'
    | 'provenance'
    | 'motionColumns'
    | 'attachment'
    | 'path'
    | 'frame'
    | 'authoredInputs'
  >,
) {
  const columns: AuthoredColumn[] = []
  const { layout, profile, poseColumns, provenance } = plan
  let end = layout.stride / 4
  function tail(names: readonly string[]) {
    end -= names.length * 4
    for (const [i, name] of names.entries()) columns.push({ name, start: end + 4 * i, length: 4 })
  }
  function integer(name: string, length = 4) {
    end -= length
    columns.push({ name, start: end, length, integer: true })
  }
  if (profile) tail(['sprite', 'style', 'launch'])
  if (poseColumns) tail(['axisX', 'axisY', 'axisZ', 'poseKeys'])
  if (plan.motionColumns) tail(motionFields(plan))
  if (plan.path) tail(pathColumns)
  if (plan.attachment === 'origin') tail(['originOffset'])
  if ((plan.attachment === 'socket' || plan.attachment === 'oriented') && !plan.motionColumns)
    tail(['localPosition', 'localVelocity'])
  if (plan.attachment === 'oriented') tail(['eventAxis'])
  if (plan.frame) integer('frameClock')
  if (provenance) integer('origin', provenance.columns * 4)
  if (plan.authoredInputs?.batch) integer('tableBatch')
  return columns
}
