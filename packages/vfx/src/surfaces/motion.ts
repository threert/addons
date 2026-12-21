import { vec, vector } from '../data/values.ts'
import { check, fail } from '../error.ts'
import type { Vec3 } from '../types.ts'
import { deform } from './deform.ts'
import { jumps, type Geometry } from './geometry.ts'
import type { SurfaceGeometry, SurfaceInterval } from './types.ts'

export type Translation = {
  kind: 'plane' | 'box' | 'sphere'
  origin: Vec3
  delta: Vec3
  /** Unit normal, box half-extents or sphere radius in X. */
  shape: Vec3
}

const translations = new WeakMap<SurfaceInterval, Translation>()
export const translationOf = (interval: SurfaceInterval) => translations.get(interval)
const add = (a: Vec3, b: Vec3, k: number) => vec(a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k)

function readTranslation(a: SurfaceGeometry, b: SurfaceGeometry, path: string): Translation {
  check(a.kind === b.kind, path + '/kind', 'expected a fixed surface kind at both times')
  if (a.kind === 'plane' && b.kind === 'plane') {
    check(
      a.normal!.every((v, i) => Math.abs(v - b.normal![i]) < 1e-12),
      path + '/normal',
      'expected a translating plane with a fixed normal',
    )
    return { kind: 'plane', origin: a.origin!, delta: add(b.origin!, a.origin!, -1), shape: a.normal! }
  }
  if (a.kind === 'sdf' && b.kind === 'sdf' && a.shape !== 'volume' && b.shape !== 'volume') {
    const origin = a.center,
      delta = add(b.center, a.center, -1)
    if (a.shape === 'box' && b.shape === 'box') {
      check(
        a.halfSize.every((v, i) => v === b.halfSize[i]),
        path + '/halfSize',
        'expected constant half-extents',
      )
      return { kind: 'box', origin, delta, shape: a.halfSize }
    }
    if (a.shape === 'sphere' && b.shape === 'sphere') {
      check(a.radius === b.radius, path + '/radius', 'expected a constant radius')
      return { kind: 'sphere', origin, delta, shape: vec(a.radius, 0, 0) }
    }
    fail(path + '/shape', 'expected a fixed SDF shape at both times')
  }
  return fail(
    path + '/kind',
    'continuous contact requires a translating plane, sphere, box or fixed-topology mesh',
  )
}

function rigid(
  g: Geometry,
  spec: Translation,
  dt: number,
  maxDistance: number,
  path: string,
): SurfaceInterval {
  const { delta } = spec
  const discontinuous = jumps(spec.origin, add(spec.origin, delta, 1), maxDistance)
  const surfaceVelocity = vec(delta[0] / dt, delta[1] / dt, delta[2] / dt)
  if (!discontinuous) vector(surfaceVelocity, path)
  return {
    discontinuous,
    sweep(from, to, start = 0) {
      // Subtract the translation of each endpoint separately. The original
      // plane or SDF cast now sees the exact relative segment.
      const hit = g.sweep(add(from, delta, -start), add(to, delta, -1))
      if (!hit) return
      const fraction = start + (1 - start) * hit.fraction
      const position = add(hit.position, delta, fraction)
      vector(position, path)
      return Object.freeze({ ...hit, position, surfaceVelocity })
    },
    follow(point, start = 0, end = 1) {
      const position = add(point.position, delta, end - start)
      vector(position, path)
      return Object.freeze({ position, normal: point.normal, surfaceVelocity })
    },
  }
}

export function surfaceInterval(
  a: Geometry,
  b: Geometry,
  dt: number,
  maxDistance: number,
  path: string,
): SurfaceInterval {
  const mesh =
    a.definition.kind === 'mesh' && b.definition.kind === 'mesh'
      ? deform(a.definition, b.definition, dt, maxDistance, path)
      : undefined
  const translation = mesh ? undefined : Object.freeze(readTranslation(a.definition, b.definition, path))
  const impl = mesh ?? rigid(a, translation!, dt, maxDistance, path)
  const { discontinuous } = impl
  const checkStart = (t: number) =>
    check(typeof t === 'number' && t >= 0 && t <= 1, '/start', 'expected a fraction in [0,1]')
  const interval = Object.freeze<SurfaceInterval>({
    discontinuous,
    sweep(from, to, start = 0) {
      vector(from, '/from')
      vector(to, '/to')
      checkStart(start)
      if (!discontinuous && start < 1) return impl.sweep(from, to, start)
    },
    follow(point, start = 0, end = 1) {
      checkStart(start)
      check(typeof end === 'number' && end >= start && end <= 1, '/end', 'expected a fraction in [start,1]')
      vector(point?.position, '/point/position')
      vector(point.normal, '/point/normal')
      if (!discontinuous) return impl.follow(point, start, end)
    },
  })
  if (translation) translations.set(interval, translation)
  return interval
}
