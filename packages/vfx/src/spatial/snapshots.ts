import type { Vec3 } from '../types.ts'
import { dict } from '../data/values.ts'
import { createPath } from './path.ts'
import type { PathDefinition, PathPoint, PathSampler, WorldTransform } from './types.ts'

type Paths = Readonly<Record<string, PathSampler>>
const references = new WeakMap<PathDefinition, readonly string[]>()

/** Definitions are frozen by compilation. Collect each endpoint and cubic
 * control once, including controls whose endpoints are both constants. */
function dependencies(spec: PathDefinition) {
  const cached = references.get(spec)
  if (cached) return cached
  const names = new Set<string>()
  const use = (point: PathPoint) => {
    if ('binding' in point) names.add(point.binding)
  }
  use(spec.from)
  for (const segment of spec.kind === 'spline' ? spec.segments : [spec]) {
    use(segment.to)
    if (segment.controls) {
      use(segment.controls[0])
      use(segment.controls[1])
    }
  }
  const result = [...names]
  references.set(spec, result)
  return result
}

const same = (a: Vec3, b: Vec3) => a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2])

/** Compare checked snapshots, including in-place edits of the host's input
 * arrays. An explicit basis supplies the whole linear transform for offsets. */
export function samePathTransform(a: WorldTransform | undefined, b: WorldTransform) {
  if (!a || !same(a.position, b.position)) return false
  if (a.basis || b.basis)
    return !!(
      a.basis &&
      b.basis &&
      same(a.basis[0], b.basis[0]) &&
      same(a.basis[1], b.basis[1]) &&
      same(a.basis[2], b.basis[2])
    )
  return (
    same(a.scale, b.scale) && (a.rotation === b.rotation || a.rotation.every((v, i) => v === b.rotation[i]))
  )
}

/** Reuse immutable samplers across unchanged frames. The prior sampler of
 * each edited path still seeds transport and closed-loop seam correction. */
export function samplePaths(
  specs: Readonly<Record<string, PathDefinition>>,
  poses: ReadonlyMap<string, WorldTransform>,
  previous?: Paths,
  changed?: ReadonlySet<string>,
): Paths {
  if (previous && !changed) return previous
  let next = previous ? undefined : dict<PathSampler>()
  for (const [key, spec] of Object.entries(specs)) {
    if (previous && !dependencies(spec).some(name => changed!.has(name))) continue
    const sampler = createPath(spec, poses, previous?.[key])
    if (sampler === previous?.[key]) continue
    next ??= Object.assign(dict<PathSampler>(), previous)
    next[key] = sampler
  }
  return next ? Object.freeze(next) : previous!
}
