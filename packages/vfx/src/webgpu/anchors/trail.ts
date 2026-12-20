import { check } from '../../error.ts'
import { id, record } from '../../source.ts'
import { micros } from '../../data/values.ts'
import type { PathDefinition } from '../../spatial/types.ts'
import type { LiveAnchors } from './index.ts'

export interface AnchorTrailOptions {
  /** Length of the sampled motion in seconds. */
  readonly duration: number
  /** Number of connected intervals. Default 16. */
  readonly segments?: number
  /** Namespace for the generated world bindings. Defaults to the anchor name. */
  readonly prefix?: string
}

/** A material ribbon following the actual motion of one named anchor. The
 * serializable definition is independent of the active rig and current view. */
export function anchorTrail<K extends string>(name: K, options: AnchorTrailOptions) {
  id(name, '/trail/name')
  record(options as unknown, '/trail', ['duration', 'segments', 'prefix'])
  const count = options.segments ?? 16,
    span = micros(options.duration, '/trail/duration', true)
  check(
    Number.isSafeInteger(count) && count >= 1 && count <= 128 && span >= count,
    '/trail/segments',
    'expected 1 to 128 intervals of at least one microsecond each',
  )
  const prefix = options.prefix ?? name
  id(prefix, '/trail/prefix')
  const points = Array.from({ length: count + 1 }, (_, i) => ({ binding: prefix + 'Sample' + i }))
  id(points[count].binding, '/trail/prefix')
  const path: PathDefinition = {
    kind: 'spline',
    arcLength: true,
    from: points[0],
    segments: points.slice(1).map(to => ({ kind: 'line', to })),
  }
  const binding = { type: 'point3', space: 'world', missing: 'drain' } as const
  const bindings = Object.fromEntries(points.map(p => [p.binding, binding]))
  function connect(rig: Pick<LiveAnchors<K>, 'delayed'>) {
    return Object.fromEntries(
      points.map((p, i) => [p.binding, rig.delayed(name, (span * ((count - i) / count)) / 1e6)]),
    )
  }
  return { path, bindings, connect }
}
