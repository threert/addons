import type * as T from 'three/webgpu'
import { queuePolicies } from '../../stateless/batch.ts'
import type { BurstSample, EffectProgram } from '../../types.ts'
import { sortView } from '../sorting/index.ts'

interface Draw {
  mesh: T.Mesh
  depth: number
}

/** A single transparent output can sort its separate play draws without
 * crossing any other output. This is a launch-center approximation for
 * analytical draws. Explicit particle sort requests use an order buffer. */
export function createPlayOrder(programs: Iterable<EffectProgram>) {
  const policies = queuePolicies(programs)
  const queues = new Map<number, Draw[]>()
  let view: Float32Array | undefined

  function register(mesh: T.Mesh) {
    const queue = mesh.renderOrder
    if (policies.get(queue) !== 'transparent') return
    const draw = { mesh, depth: 0 }
    let group = queues.get(queue)
    if (!group) queues.set(queue, (group = []))
    group.push(draw)
    return (samples: readonly BurstSample[]) => {
      if (!view || !samples.length) return
      let sum = 0
      for (const { position: p } of samples)
        sum += (p[0] - view[0]) * view[4] + (p[1] - view[1]) * view[5] + (p[2] - view[2]) * view[6]
      draw.depth = sum / samples.length
    }
  }

  function begin(camera?: T.Camera) {
    view = queues.size && camera ? sortView(camera) : undefined
  }

  function commit() {
    for (const [queue, draws] of queues) {
      if (view) draws.sort((a, b) => b.depth - a.depth || a.mesh.id - b.mesh.id)
      // Authored queues are integers. Fractional ranks stay inside this
      // queue, and remain stable when a draw is hidden between updates.
      for (let i = 0; i < draws.length; i++)
        draws[i].mesh.renderOrder = view ? queue + i / draws.length : queue
    }
  }
  function dispose() {
    queues.clear()
    view = undefined
  }
  return { register, begin, commit, dispose }
}
export type PlayOrder = ReturnType<typeof createPlayOrder>
