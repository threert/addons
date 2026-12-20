import { check, child } from '../error.ts'
import { freeze, record } from '../source.ts'
import { planSimulationStages, type SimulationStage, type StageResource } from '../stages/index.ts'
import { scalar, validatedLibrary } from './validate.ts'
import type {
  BehaviorBudget,
  BehaviorLibraryPlan,
  BehaviorLibrarySource,
  BehaviorProgramPlan,
  SwarmModule,
} from './types.ts'

function programPlan(library: BehaviorLibrarySource, key: string): BehaviorProgramPlan {
  const source = library.programs[key]
  const { capacity } = source
  const anchors = new Set<string>()
  let swarm: SwarmModule | undefined
  for (const entry of source.use) {
    const module = library.modules[typeof entry === 'string' ? entry : entry.module]
    if (module.kind === 'swarm') swarm = module
    const points =
      'from' in module
        ? [module.from, module.to]
        : module.kind === 'arrive'
          ? [module.target]
          : module.kind === 'surface'
            ? [module.point]
            : []
    for (const point of points) if (typeof point === 'string') anchors.add(point)
  }
  const candidates = swarm ? Math.min(swarm.maxCandidates ?? 32767, capacity - 1) : 0
  const resources: Record<string, StageResource> = Object.create(null)
  const sequence: SimulationStage[] = []
  // Prefix length separates e.g. a_b/c from a/b_c. No user id ever enters WGSL.
  const prefix = 'B' + library.id.length + '_' + library.id + '_' + key + '_'
  function stage(id: string, iterate: string, reads: string[], writes: string[], clear?: string[]) {
    sequence.push({ id, kernel: prefix + id, iterate, reads, writes, ...(clear ? { clear } : {}) })
  }
  const anchorWords = anchors.size ? 1 + 3 * anchors.size : 0
  const inputs = ['particles']
  if (anchors.size) {
    resources.scene = { kind: 'buffer', format: 'f32', length: anchorWords }
    stage('anchors', 'scene', ['scene'], ['scene'])
    inputs.push('scene')
  }
  if (swarm) {
    const [w, h, d] = swarm.buckets,
      buckets = w * h * d
    resources.members = { kind: 'grid', format: 'u32', size: [Math.ceil(capacity / 32), buckets] }
    resources.pages = { kind: 'grid', format: 'u32', size: [Math.ceil(capacity / 1024), buckets] }
    resources.steering = { kind: 'grid', format: 'f32', size: [3, capacity] }
    resources.query = { kind: 'grid', format: 'u32', size: [3, capacity] }
    stage('bin', 'particles', ['particles'], ['members'], ['members'])
    stage('pages', 'members', ['members'], ['pages'], ['pages'])
    stage('gather', 'particles', ['particles', 'members', 'pages'], ['steering', 'query'])
    inputs.push('steering')
  }
  resources.overflow = { kind: 'buffer', format: 'u32', length: 1 }
  stage('resolve', 'particles', inputs, ['particles', 'overflow'], ['overflow'])
  const stages = { resources, sequence }
  const simulation = planSimulationStages(stages, child('/programs', key) + '/stages')
  const invocations = sequence.reduce((sum, s) => {
    const n = s.iterate === 'particles' ? capacity : simulation.resources[s.iterate].length
    // A portable device may split a dispatch into rows of at most 65,535
    // workgroups. Include the last partially occupied row in the bound.
    const groups = Math.ceil(n / 64)
    let padded = groups
    for (let rows = 2; rows <= Math.ceil(groups / 65535); rows++)
      padded = Math.max(padded, Math.ceil(groups / rows) * rows)
    return sum + padded * 64
  }, 0)
  return {
    source,
    anchors: [...anchors],
    ...(swarm ? { swarm } : {}),
    candidates,
    stages,
    simulation,
    cost: {
      bytes: simulation.storageBytes + simulation.overheadBytes,
      dispatches: simulation.dispatches,
      comparisons: candidates * capacity,
      invocations,
      anchorBytes: anchorWords * 4,
    },
  }
}

/** Resolve the serializable document without importing a GPU library. */
export function planBehaviorLibrary(
  input: BehaviorLibrarySource | string,
  budget: BehaviorBudget = {},
): BehaviorLibraryPlan {
  const source = validatedLibrary(input)
  record(budget as unknown, '/budget', [
    'copies',
    'maxBytes',
    'maxDispatches',
    'maxComparisons',
    'maxInvocations',
  ])
  const copies = budget.copies === undefined ? 1 : budget.copies
  scalar(copies, '/budget/copies', 1, 1024, true)
  const programs: Record<string, BehaviorProgramPlan> = Object.create(null)
  const cost = { bytes: 0, dispatches: 0, comparisons: 0, invocations: 0, anchorBytes: 0 }
  for (const key of Object.keys(source.programs)) {
    const program = programPlan(source, key)
    programs[key] = program
    for (const name of Object.keys(cost) as (keyof typeof cost)[]) cost[name] += copies * program.cost[name]
  }
  for (const [name, total] of Object.entries({
    maxBytes: cost.bytes,
    maxDispatches: cost.dispatches,
    maxComparisons: cost.comparisons,
    maxInvocations: cost.invocations,
  })) {
    const limit = budget[name as keyof BehaviorBudget]
    if (limit === undefined) continue
    const path = child('/budget', name)
    scalar(limit, path, 0, Number.MAX_SAFE_INTEGER, true)
    check(total <= limit, path, 'behavior programs require ' + total + ', budget permits ' + limit)
  }
  return freeze({ source, programs, copies, cost })
}

/** Supply the physical pool capacity, not a quality-dependent draw count. */
export function checkBehaviorCapacity(
  plan: BehaviorLibraryPlan,
  id: string,
  capacity: number,
): BehaviorProgramPlan {
  const path = child('/programs', id)
  check(Object.hasOwn(plan.programs, id), path, 'unknown behavior program')
  const program = plan.programs[id]
  scalar(capacity, path + '/capacity', 1, program.source.capacity, true)
  return program
}
