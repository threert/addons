import { compileBehaviorGraph } from './graph.ts'
import { check, child } from '../error.ts'
import { id, record, snapshot } from '../source.ts'
import type { Vec3 } from '../types.ts'
import type {
  BehaviorAnchors,
  BehaviorLibrarySource,
  BehaviorModule,
  BehaviorProgramPlan,
  BehaviorGraph,
  BehaviorUse,
} from './types.ts'

export function scalar(
  value: unknown,
  path: string,
  min = 0,
  max = 10000,
  integer = false,
): asserts value is number {
  check(
    typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max &&
      (!integer || Number.isInteger(value)),
    path,
    'expected ' + (integer ? 'an integer' : 'a number') + ' in [' + min + ', ' + max + ']',
  )
}
function name(value: unknown, path: string, max = 48): asserts value is string {
  id(value, path)
  check(
    !Object.hasOwn(Object.prototype, value) && value.length <= max,
    path,
    'expected a non-reserved identifier of at most ' + max + ' characters',
  )
}
export function vector(value: unknown, path: string): asserts value is Vec3 {
  check(Array.isArray(value) && value.length === 3, path, 'expected three components')
  for (let i = 0; i < 3; i++) scalar(value[i], child(path, i), -1e6, 1e6)
}
function table(
  items: unknown,
  path: string,
  min: number,
  max: number,
): asserts items is Record<string, unknown> {
  record(items, path)
  const count = Object.keys(items).length
  check(count >= min && count <= max, path, 'expected ' + min + ' to ' + max + ' entries')
}

function useList(value: unknown, path: string): asserts value is readonly BehaviorUse[] {
  check(Array.isArray(value) && value.length >= 1 && value.length <= 16, path, 'expected 1 to 16 modules')
  for (const [i, ref] of value.entries()) {
    const at = child(path, i)
    if (typeof ref === 'string') name(ref, at)
    else {
      record(ref, at, ['module', 'weight'])
      scalar(ref.weight, at + '/weight', 0, 16)
      name(ref.module, at + '/module')
    }
  }
}

function moduleSource(
  value: unknown,
  path: string,
  anchors: BehaviorAnchors,
): asserts value is BehaviorModule {
  record(value, path)
  function point(p: unknown, key: string) {
    const at = child(path, key)
    if (typeof p !== 'string') return vector(p, at)
    check(Object.hasOwn(anchors, p), at, 'unknown behavior anchor ' + p)
  }
  switch (value.kind) {
    case 'stack': {
      record(value, path, ['kind', 'combine', 'use', 'maxAcceleration'])
      check(
        value.combine === 'sum' || value.combine === 'average',
        path + '/combine',
        'expected sum or average',
      )
      if (value.maxAcceleration !== undefined) scalar(value.maxAcceleration, path + '/maxAcceleration', 0.001)
      useList(value.use, path + '/use')
      break
    }
    case 'swarm': {
      record(value, path, [
        'kind',
        'radius',
        'spacing',
        'separation',
        'alignment',
        'cohesion',
        'buckets',
        'viewCos',
        'maxCandidates',
      ])
      scalar(value.radius, path + '/radius', 0.001)
      scalar(value.spacing, path + '/spacing', 0.001, value.radius)
      for (const key of ['separation', 'alignment', 'cohesion']) scalar(value[key], child(path, key))
      if (value.viewCos !== undefined) scalar(value.viewCos, path + '/viewCos', -1, 1)
      if (value.maxCandidates !== undefined)
        scalar(value.maxCandidates, path + '/maxCandidates', 1, 32767, true)
      const buckets = value.buckets
      check(Array.isArray(buckets) && buckets.length === 3, path + '/buckets', 'expected three bucket counts')
      buckets.forEach((v, i) => scalar(v, child(path + '/buckets', i), 3, 24, true))
      break
    }
    case 'arrive': {
      record(value, path, ['kind', 'target', 'speed', 'slowRadius', 'stopRadius', 'response'])
      point(value.target, 'target')
      scalar(value.speed, path + '/speed')
      scalar(value.slowRadius, path + '/slowRadius', 0.001)
      scalar(value.response, path + '/response', 0.001)
      if (value.stopRadius !== undefined) {
        scalar(value.stopRadius, path + '/stopRadius')
        check(
          Math.fround(value.stopRadius) < Math.fround(value.slowRadius),
          path + '/stopRadius',
          'stopRadius must be below slowRadius in f32',
        )
      }
      break
    }
    case 'vortex':
    case 'avoid': {
      point(value.from, 'from')
      point(value.to, 'to')
      scalar(value.radius, path + '/radius', 0.001)
      if (value.kind === 'vortex') {
        record(value, path, ['kind', 'from', 'to', 'radius', 'swirl', 'pull', 'lift'])
        for (const key of ['swirl', 'pull', 'lift']) scalar(value[key], child(path, key), -10000)
      } else {
        record(value, path, ['kind', 'from', 'to', 'radius', 'clearance', 'anticipation', 'strength'])
        scalar(value.clearance, path + '/clearance', 0.001)
        scalar(value.anticipation, path + '/anticipation', 0, 10)
        scalar(value.strength, path + '/strength')
      }
      break
    }
    case 'surface': {
      record(value, path, ['kind', 'point', 'normal', 'height', 'stiffness', 'damping'])
      point(value.point, 'point')
      vector(value.normal, path + '/normal')
      check(
        Math.hypot(...value.normal) >= 1e-6,
        path + '/normal',
        'expected a nonzero normal with length at least 0.000001',
      )
      scalar(value.height, path + '/height', -10000)
      scalar(value.stiffness, path + '/stiffness')
      scalar(value.damping, path + '/damping')
      break
    }
    default:
      check(false, path + '/kind', 'expected swarm, arrive, vortex, avoid, surface or stack')
  }
}

export function validatedLibrary(source: BehaviorLibrarySource) {
  const data = snapshot(source)
  record(data, '', ['format', 'id', 'anchors', 'modules', 'programs'])
  check(data.format === 'threert.behaviors/1', '/format', 'expected threert.behaviors/1')
  name(data.id, '/id', 16)
  const anchors = data.anchors === undefined ? {} : data.anchors
  table(anchors, '/anchors', 0, 32)
  for (const [key, item] of Object.entries(anchors)) {
    name(key, child('/anchors', key))
    vector(item, child('/anchors', key))
  }
  table(data.modules, '/modules', 1, 64)
  for (const [key, item] of Object.entries(data.modules)) {
    const path = child('/modules', key)
    name(key, path)
    moduleSource(item, path, anchors as BehaviorAnchors)
  }
  const modules = data.modules as BehaviorLibrarySource['modules']
  const graphs: Record<string, BehaviorGraph> = Object.create(null)
  const covered = new Set<string>()
  table(data.programs, '/programs', 1, 32)
  for (const [key, item] of Object.entries(data.programs)) {
    const path = child('/programs', key)
    name(key, path, 16)
    record(item, path, ['capacity', 'maxSpeed', 'maxAcceleration', 'use'])
    scalar(item.capacity, path + '/capacity', 1, 32768, true)
    scalar(item.maxSpeed, path + '/maxSpeed', 0.001)
    scalar(item.maxAcceleration, path + '/maxAcceleration', 0.001)
    useList(item.use, path + '/use')
    const graph = compileBehaviorGraph(modules, item.use, path + '/use')
    graphs[key] = graph
    for (const { id, module } of graph.steps) {
      covered.add(id)
      if (module.kind === 'swarm') {
        check(
          item.capacity * Math.min(module.maxCandidates ?? 32767, item.capacity - 1) <= 2 ** 26,
          path + '/capacity',
          'exceeds 67,108,864 candidate tests per submission, reduce capacity or set maxCandidates',
        )
      }
    }
  }
  for (const [key, entry] of Object.entries(modules)) {
    if (entry.kind === 'stack' && !covered.has(key)) {
      const graph = compileBehaviorGraph(modules, key, child('/modules', key))
      for (const node of graph.steps) covered.add(node.id)
    }
  }
  return { source: data as unknown as BehaviorLibrarySource, graphs }
}

/** Check a document and all its dependencies without allocating stage resources. */
export function validateBehaviorLibrary(source: BehaviorLibrarySource): void {
  validatedLibrary(source)
}

/** A supplied table replaces all overrides. Resolve only the anchors used by this program. */
export function resolveAnchors(
  source: BehaviorLibrarySource,
  program: BehaviorProgramPlan,
  values: BehaviorAnchors,
) {
  record(values as unknown, '/anchors')
  for (const [key, value] of Object.entries(values)) {
    const path = child('/anchors', key)
    check(program.anchors.includes(key), path, 'anchor is not used by this program')
    vector(value, path)
  }
  const result: Record<string, Vec3> = Object.create(null)
  for (const key of program.anchors)
    result[key] = Object.hasOwn(values, key) ? values[key] : source.anchors![key]
  return result
}
