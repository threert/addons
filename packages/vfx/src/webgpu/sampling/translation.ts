import { check, child } from '../../error.ts'
import { motionRows, type MovingLayout } from '../../surfaces/device.ts'
import { translationOf } from '../../surfaces/motion.ts'
import type { SurfaceRuntime } from '../../surfaces/types.ts'

/** The upload scales with elapsed ticks, independent of particle count.
 * Keep all receivers in the existing control buffer and validate the full
 * segment before the caller commits its clock or submits any GPU work. */
export function writeTranslation(
  receiver: MovingLayout,
  surfaces: SurfaceRuntime | undefined,
  hz: number,
  first: number,
  steps: number,
  data: Float32Array,
  offset: number,
) {
  if (!steps) return offset
  const { surface, kind, maxSurfaceSpeed } = receiver
  const path = child('/surfaces', surface)
  check(
    typeof surfaces?.interval === 'function',
    path,
    'expected a surface runtime for continuous GPU contact',
  )
  for (let i = 0; i < steps; i++) {
    const interval = surfaces.interval(surface, (first + i) / hz, (first + i + 1) / hz, maxSurfaceSpeed)
    const spec = translationOf(interval)
    check(
      spec?.kind === kind,
      path + '/kind',
      'expected a translating ' + kind + ' for continuous GPU contact',
    )
    const { shape, origin, delta } = spec
    if (!interval.discontinuous) {
      for (let k = 0; k < 3; k++) {
        const d = Math.fround(delta[k])
        check(
          Number.isFinite(Math.fround(d * hz)) && (d !== 0 || delta[k] === 0),
          path,
          'surface velocity exceeds device precision',
        )
        if (kind === 'plane') continue
        const extent = Math.fround(shape[kind === 'sphere' ? 0 : k])
        const a = Math.fround(origin[k]),
          b = Math.fround(a + d)
        for (const v of [a, b])
          check(
            Math.fround(v + extent) > v &&
              Math.fround(v - extent) < v &&
              Number.isFinite(Math.fround(Math.abs(v) + extent)),
            path,
            'surface extent exceeds device precision',
          )
      }
    }
    data.set(origin, offset)
    data[offset + 3] = Number(interval.discontinuous)
    if (interval.discontinuous) data.fill(0, offset + 4, offset + 7)
    else data.set(delta, offset + 4)
    data.set(shape, offset + 8)
    data[offset + 7] = data[offset + 11] = 0
    offset += 4 * motionRows
  }
  return offset
}
