import { scalar } from '../data/values.ts'
import { check } from '../error.ts'
import { id, record } from '../source.ts'
import type { BeamSettings, PathSampler, Resources } from '../types.ts'

export function validateBeam(
  s: unknown,
  p: string,
  paths: ReadonlySet<string>,
  resources: Resources,
): asserts s is BeamSettings {
  record(s, p, ['path', 'material', 'bindings', 'segments', 'facing', 'uv'])
  id(s.path, p + '/path')
  check(paths.has(s.path), p + '/path', 'expected a declared path')
  const at = p + '/material'
  id(s.material, at)
  check(!Object.hasOwn(Object.prototype, s.material), at, 'reserved resource identifier')
  check(typeof resources?.materials?.get === 'function', at, 'expected a material registry')
  const material = resources.materials.get(s.material)
  check(
    material?.id === s.material && material.parameters,
    at,
    'material program ' + s.material + ' not found',
  )
  if ('bindings' in s) record(s.bindings, p + '/bindings')
  if ('segments' in s) {
    const n = s.segments
    check(
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= 1024,
      p + '/segments',
      'expected 1 to 1024 subdivisions',
    )
  }
  if ('facing' in s)
    check(s.facing === 'camera' || s.facing === 'path', p + '/facing', 'expected camera or path')
  if ('uv' in s) {
    const uv = s.uv,
      q = p + '/uv'
    record(uv, q, ['tileLength', 'offset', 'scroll'])
    if ('tileLength' in uv) {
      scalar(uv.tileLength, q + '/tileLength')
      check(Math.fround(uv.tileLength) > 0, q + '/tileLength', 'expected a positive tile length in metres')
    }
    if ('offset' in uv) scalar(uv.offset, q + '/offset')
    if ('scroll' in uv) scalar(uv.scroll, q + '/scroll')
  }
}

/** Clip the last cell at the growing tip. Earlier vertices, knots and UVs
 * therefore stay fixed as progress increases. Distances are in world metres. */
export function beamDistances(path: PathSampler, progress: number, segments = 64) {
  const end = path.length * progress
  if (!(end > 0)) return []
  const stops = path.segmentDistances ?? [0, path.length]
  const result = [0]
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1],
      b = stops[i],
      span = b - a
    if (a >= end) break
    if (!span) continue
    // Round cumulative counts rather than rounding every span up. Tiny
    // sections still keep their corner, even when the target count is low.
    let n = Math.max(1, Math.round((b / path.length) * segments) - Math.round((a / path.length) * segments))
    if (n < 3) {
      const x = path.sampleDistance(a).position,
        y = path.sampleDistance(b).position
      // A cubic loop can start and finish at the same point.
      if (Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < span * (1 - 1e-8)) n = 3
    }
    for (let k = 1; k <= n; k++) {
      const d = Math.min(end, k === n ? b : a + span * (k / n))
      if (d > result[result.length - 1]) result.push(d)
      if (d === end) return result
    }
  }
  return result
}
