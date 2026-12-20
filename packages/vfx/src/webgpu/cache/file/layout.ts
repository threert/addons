import { check } from '../../../error.ts'
import { graphLayouts } from '../../pool/state.ts'
import type { GpuParticlePool } from '../../pool/types.ts'
import type { Assignment } from '../../../data/plan.ts'
import type { Collection } from '../target.ts'
import { checksum, filePath } from './format.ts'

const order = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)
const expression = ({ name, type, read }: Assignment) => ({ name, type, ir: read.ir })

// Files never supply a shader, resource layout, route callback or buffer
// address. Compare against a description built from the current live owners.
export function describe(collection: Collection) {
  const path = filePath + '/configuration'
  collection.validate()
  const registry = collection.registry?.state
  const names = new Map(collection.layers.map(l => [l.pool, l.name]))
  const groups = new Set<ReadonlySet<GpuParticlePool>>()
  const layers = collection.layers
    .map(({ state, stages, name, pool, graphs }) => {
      for (const graph of graphs) groups.add(graph)
      const { emitter, materialReads, ...layout } = state.plan
      check(
        !layout.profile && !layout.sdf && !layout.spawn && !layout.authoredInputs,
        path,
        'archive native pools without external simulation resource bindings',
      )
      const { init, update, outputs, publish } = emitter
      const subscription = registry?.owners.active.get(pool)?.cursor
      check(!subscription || subscription.fixed, path, 'a portable subscription needs a fixed burst template')
      return {
        name,
        layout,
        publisher: state.publisher,
        template: subscription?.fixed,
        init: init.map(expression),
        update: update.map(expression),
        outputs: Object.entries(outputs).map(([key, read]) => [key, read.ir]),
        publish: publish && {
          on: publish.on,
          channel: publish.channel,
          writes: publish.writes.map(expression),
        },
        material: materialReads.map(m => [m.key, m.type, m.type === 'vec4' ? m.lanes : m.ir]),
        stages: stages.map(({ stage }) => ({
          plan: stage.executor.plan,
          kernels: stage.bodies.map(body => [body.length, checksum(new TextEncoder().encode(body))]),
        })),
      }
    })
    .sort((a, b) => order(a.name, b.name))

  const graphs = Array.from(groups, g => {
    const graph = graphLayouts.get(g)
    check(graph, path, 'unavailable event graph configuration')
    const { pools, plan } = graph
    check(
      plan.edges.every(edge => typeof edge.burst !== 'function'),
      path,
      'portable routes need fixed burst templates',
    )
    return { order: plan.order.map(k => [k, names.get(pools.get(k)!)]), edges: plan.edges }
  }).sort((a, b) => order(JSON.stringify(a), JSON.stringify(b)))
  const channels = registry && {
    rings: [...registry.rings.values()],
    sources: registry.sources,
    publishers: registry.publishers,
  }
  // The cache may pack pages differently across devices, or receive the
  // same named pools in another order. Only the logical source order travels.
  const blocks = collection.sources
    .map(({ buffer, pointer, bank }, source) => ({ pointer, bank, source, size: buffer.size }))
    .sort((a, b) => order(a.pointer, b.pointer) || (a.bank ?? 0) - (b.bank ?? 0))
  const offsets: number[] = []
  let cursor = 0
  const regions = blocks.map(({ source, size }) => {
    const offset = cursor
    offsets[source] = offset
    cursor += size
    return { source, size, offset }
  })
  const config = {
    layers,
    graphs,
    channels,
    blocks: blocks.map(({ pointer, bank, size }) => ({ pointer, bank, size })),
  }
  return { config, regions, offsets }
}
