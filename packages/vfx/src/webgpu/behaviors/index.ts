import {
  checkBehaviorCapacity,
  planBehaviorLibrary,
  type BehaviorAnchors,
  type BehaviorBudget,
  type BehaviorLibraryPlan,
  type BehaviorLibrarySource,
} from '../../behaviors/index.ts'
import { resolveAnchors } from '../../behaviors/validate.ts'
import { check, child } from '../../error.ts'
import { freeze } from '../../source.ts'
import type { SimulationStages } from '../../stages/index.ts'
import type { GpuSimulationStages, GpuStageKernel, GpuStageKernels } from '../stages/index.ts'
import { anchorBody, resolveBody } from './steering.ts'
import { swarmBodies } from './swarm.ts'

export interface GpuBehaviorLibrary {
  readonly plan: BehaviorLibraryPlan
  /** Ordinary, serializable stage definitions. */
  readonly stages: Readonly<Record<string, SimulationStages>>
  /** Pass the trusted registry to VfxRuntime.stageKernels. */
  readonly kernels: GpuStageKernels
  /** Validate an emitter's planned pool capacity before attaching a program. */
  bind(id: string, capacity: number): SimulationStages
  /** Replace per-play scene points before submitting a frame. Returns the byte
   * count written. Unspecified anchors revert to their authored positions. */
  setAnchors(queue: GPUQueue, executor: GpuSimulationStages, id: string, anchors: BehaviorAnchors): number
}

export function createBehaviorLibrary(
  source: BehaviorLibrarySource | string,
  budget: BehaviorBudget = {},
): GpuBehaviorLibrary {
  const plan = planBehaviorLibrary(source, budget)
  const kernels: Record<string, GpuStageKernel> = Object.create(null)
  const stages: Record<string, SimulationStages> = Object.create(null)
  for (const [key, p] of Object.entries(plan.programs)) {
    stages[key] = p.stages
    const bodies: Record<string, string> = { resolve: resolveBody(plan.source, p) }
    if (p.anchors.length) bodies.anchors = anchorBody(plan.source, p)
    if (p.swarm) Object.assign(bodies, swarmBodies(p))
    for (const stage of p.simulation.sequence) {
      kernels[stage.kernel] = { ...stage.signature, body: bodies[stage.id] }
    }
  }
  return Object.freeze({
    plan,
    stages: freeze(stages),
    kernels: freeze(kernels),
    bind(id: string, capacity: number) {
      return checkBehaviorCapacity(plan, id, capacity).stages
    },
    setAnchors(queue: GPUQueue, executor: GpuSimulationStages, id: string, anchors: BehaviorAnchors) {
      const p = checkBehaviorCapacity(plan, id, 1)
      const sequence = executor.plan.sequence
      check(
        !executor.disposed &&
          sequence.length === p.simulation.sequence.length &&
          sequence.every((stage, i) => stage.kernel === p.simulation.sequence[i].kernel),
        child('/programs', id),
        'expected a live stage executor for this behavior program',
      )
      const values = resolveAnchors(plan.source, p, anchors)
      if (!p.anchors.length) return 0
      const table = new Float32Array(p.cost.anchorBytes / 4)
      table[0] = 1
      p.anchors.forEach((key, i) => table.set(values[key], 1 + 3 * i))
      const buffer = executor.buffer('scene')
      check(table.byteLength === buffer.size, '/anchors', 'scene table layout mismatch')
      queue.writeBuffer(buffer, 0, table)
      return table.byteLength
    },
  })
}
