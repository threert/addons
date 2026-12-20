import { check, child } from '../../error.ts'
import type { PoolTrajectory } from '../../execution/paths.ts'
import type { DeviceFrame } from '../../execution/host.ts'
import { curveTable } from '../../spatial/path.ts'
import type { PathSampler } from '../../spatial/types.ts'
import type { SpaceFrame, SpacePose } from './space.ts'

export interface TrajectoryFrame {
  readonly data: Float32Array
  readonly changed: boolean
}

const tables = new WeakMap<PathSampler, Float32Array>()
/** One compact control table per path snapshot. Every particle solves its
 * own coordinate, transported frame and velocity in the compute shader. */
function controlData(path: PathSampler) {
  const table = curveTable(path)
  const data = new Float32Array(table ? 20 + 8 * table.knots.length : 16)
  data.set(path.from)
  data[3] = path.length
  data.set(path.to, 4)
  if (table) {
    for (let i = 0; i < 3; i++) data.set(table.edges[i], 8 + 4 * i)
    data[11] = table.knots.length
    data[15] = table.span
    data[19] = table.knots.at(-1)!.distance
    let start = 20
    for (const point of table.knots) {
      data.set(point.basis.tangent, start)
      data[start + 3] = point.t
      data.set(point.basis.normal, start + 4)
      data[start + 7] = point.distance
      start += 8
    }
  } else {
    // Includes a cubic whose endpoints and control points all coincide.
    const { tangent, normal } = path.sample(0)
    data.set(tangent, 8)
    data.set(normal, 12)
  }
  tables.set(path, data)
  return data
}

export function trajectoryFrame(
  plan: PoolTrajectory,
  frame: DeviceFrame,
  previous?: Float32Array,
): TrajectoryFrame {
  const id = plan.rule.id,
    at = child('/paths', id),
    sampler = frame.paths?.[id]
  check(sampler, at, 'expected a path snapshot')
  const data = tables.get(sampler) ?? controlData(sampler)
  if (data === previous) return { data, changed: false }
  check(data.length <= plan.words && data.every(Number.isFinite), at, 'path exceeds device control limits')
  if (plan.rule.stretchX !== undefined)
    check(
      Number.isFinite(Math.fround(data[3] * plan.rule.stretchX)),
      at,
      'path stretch exceeds device precision',
    )
  if (previous && data.length === previous.length && data.every((v, i) => v === previous[i]))
    return { data: previous, changed: false }
  return { data, changed: !!previous }
}

/** Local trail histories attach to the path's start frame, or the fixed
 * sample. This transform is shared even when particles travel independently. */
export function trailPose(frame: DeviceFrame, plan: PoolTrajectory, current: SpacePose) {
  const p = plan.rule
  const f = frame.paths![p.id].sample(p.mode === 'fixed' ? (p.from ?? 0) : 0, p.offset)
  const { tangent: x, normal: y, binormal: z } = f
  const basis =
    p.align === false
      ? current.basis
      : current.basis.map((_, i) => {
          const j = i % 3,
            k = i - j,
            b = current.basis
          return x[j] * b[k] + y[j] * b[k + 1] + z[j] * b[k + 2]
        })
  return { position: f.position, basis }
}

export function trailFrame(current: SpacePose, previous?: SpacePose): SpaceFrame {
  const changed =
    !!previous &&
    (current.position.some((v, i) => v !== previous.position[i]) ||
      current.basis.some((v, i) => v !== previous.basis[i]))
  return { current, previous: previous ?? current, changed }
}
