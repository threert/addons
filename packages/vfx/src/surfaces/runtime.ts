import { dict, micros, scalar, vector } from '../data/values.ts'
import { check, child, EffectError, fail } from '../error.ts'
import { mix } from '../model.ts'
import { id } from '../source.ts'
import { plain, plane, type Geometry } from './geometry.ts'
import { heightfield } from './heightfield.ts'
import { mesh } from './mesh.ts'
import { sdf } from './sdf.ts'
import { depth } from './depth.ts'
import { surfaceSnapshots } from './sharing.ts'
import { withStaticSurfaces } from './static.ts'
import type {
  SurfaceBindings,
  SurfaceDefinition,
  SurfaceGeometry,
  SurfacePlan,
  SurfaceProvider,
  SurfaceRuntime,
  SurfaceView,
} from './types.ts'

const path = '/surfaces'
type Ready = Readonly<Record<string, Geometry>>
// Share immutable acceleration data between plays without serializing it into plans.
const prepared = new WeakMap<SurfaceGeometry, Geometry>()

function geometry(input: unknown, p: string): Geometry {
  plain(input, p)
  switch (input.kind) {
    case 'plane':
      return plane(input, p)
    case 'heightfield':
      return heightfield(input, p)
    case 'mesh':
      return mesh(input, p)
    case 'sdf':
      return sdf(input, p)
    case 'depth':
      return depth(input, p)
    default:
      return fail(p + '/kind', 'expected plane, heightfield, mesh, sdf or depth')
  }
}

export function compileSurfaces(input: unknown): SurfacePlan | undefined {
  if (input === undefined) return undefined
  plain(input, path)
  const definitions = dict<SurfaceDefinition>()
  for (const [name, value] of Object.entries(input)) {
    const p = child(path, name)
    id(name, p)
    plain(value, p)
    if (value.kind === 'host') {
      plain(value, p, ['kind', 'dynamic'])
      if ('dynamic' in value) check(typeof value.dynamic === 'boolean', p + '/dynamic', 'expected a boolean')
      definitions[name] = Object.freeze({ kind: 'host', dynamic: value.dynamic === true })
    } else {
      const ready = geometry(value, p)
      definitions[name] = ready.definition
      prepared.set(ready.definition, ready)
    }
  }
  return Object.freeze({ definitions: Object.freeze(definitions) })
}

function snapshot(provider: SurfaceProvider, time: number, name: string) {
  const p = child(path, name)
  let input: ReturnType<SurfaceProvider>
  try {
    input = provider(time)
  } catch (error) {
    if (error instanceof EffectError) fail(p + error.pointer, error.expected)
    fail(p, 'surface provider failed' + (error instanceof Error ? ' · ' + error.message : ''))
  }
  return geometry(input, p)
}

function queries(ready: Ready): Omit<SurfaceView, 'time'> {
  function get(name: string) {
    const g = ready[name]
    if (typeof name !== 'string' || !g) fail(child(path, name), 'unknown surface')
    return g
  }
  return {
    distance(name, position) {
      vector(position, '/position')
      return get(name).distance?.(position)
    },
    height(name, x, z) {
      scalar(x, '/x')
      scalar(z, '/z')
      return get(name).height(x, z)
    },
    sample(name, seed, index = 0) {
      check(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, '/seed', 'expected a uint32 seed')
      check(Number.isInteger(index) && index >= 0 && index <= 0xffffffff, '/index', 'expected a uint32 index')
      return get(name).sample(mix(seed, index))
    },
    sweep(name, from, to) {
      vector(from, '/from')
      vector(to, '/to')
      return get(name).sweep(from, to)
    },
  }
}

export function createSurfaces(
  plan: SurfacePlan | undefined,
  bindings: SurfaceBindings = {},
): SurfaceRuntime {
  plain(bindings, path)
  for (const [name, fn] of Object.entries(bindings)) {
    const p = child(path, name)
    check(plan?.definitions[name]?.kind === 'host', p, 'expected a declared host surface')
    check(typeof fn === 'function', p, 'expected a surface provider')
  }
  let ready = dict<Geometry>()
  const dynamic = new Map<string, SurfaceProvider>()
  if (plan) {
    for (const [name, value] of Object.entries(plan.definitions)) {
      if (value.kind === 'host')
        check(Object.hasOwn(bindings, name), child(path, name), 'missing surface provider')
    }
    for (const [name, value] of Object.entries(plan.definitions)) {
      if (value.kind !== 'host') ready[name] = prepared.get(value) ?? geometry(value, child(path, name))
      else if (value.dynamic) dynamic.set(name, bindings[name])
      else ready[name] = snapshot(bindings[name], 0, name)
    }
  }
  let shared = dynamic.size ? undefined : queries(ready)
  let cached: { tick: number; view: SurfaceView; epoch?: symbol } | undefined,
    disposed = false
  function at(time: number): SurfaceView {
    check(!disposed, path, 'surface runtime disposed')
    const tick = micros(time, '/time')
    const batch = shared ? undefined : surfaceSnapshots()
    if (cached?.tick === tick && (!batch || batch.epoch === cached.epoch)) return cached.view
    const seconds = tick / 1e6
    let methods = shared
    if (!methods) {
      const frame = Object.assign(dict<Geometry>(), ready)
      for (const [name, fn] of dynamic) {
        frame[name] = batch
          ? batch.capture(fn, tick, () => snapshot(fn, seconds, name))
          : snapshot(fn, seconds, name)
      }
      methods = queries(frame)
    }
    const view = Object.freeze({ time: seconds, ...methods })
    cached = { tick, view, epoch: batch?.epoch }
    return view
  }
  function dispose() {
    disposed = true
    dynamic.clear()
    ready = dict<Geometry>()
    cached = undefined
    shared = undefined
  }
  return withStaticSurfaces(Object.freeze({ at, dispose }), name => ready[name]?.definition)
}
