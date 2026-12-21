import { check, child, fail } from '../../error.ts'
import { id } from '../../source.ts'
import type { LayerAnchor } from './anchor.ts'

export interface LinkedLayer {
  readonly id: string
  readonly dependsOn?: readonly (LayerAnchor | string)[]
}

/** Stable breadth-first evaluation. Layers on the same source only wait
 * once, even if they read several offsets or instances. No callbacks run
 * until the complete dependency graph has passed preflight. */
export function orderLinkedLayers<T extends LinkedLayer>(layers: readonly T[]): readonly T[] {
  check(Array.isArray(layers), '/layers', 'expected an array of layers')
  const index = new Map<string, number>()
  const outgoing: number[][] = []
  const incoming: Map<number, string>[] = []
  const ready: number[] = []
  for (let i = 0; i < layers.length; i++) {
    const name = layers[i]?.id
    const path = child('/layers', i) + '/id'
    id(name, path)
    check(!index.has(name), path, 'duplicate layer ' + name)
    index.set(name, i)
    outgoing.push([])
    incoming.push(new Map())
  }
  for (let i = 0; i < layers.length; i++) {
    const path = child('/layers', i) + '/dependsOn'
    const deps = layers[i].dependsOn
    check(deps === undefined || Array.isArray(deps), path, 'expected an array of layer dependencies')
    if (deps)
      for (let j = 0; j < deps.length; j++) {
        const key = child(path, j)
        const value = deps[j]
        check(typeof value === 'string' || value?.kind === 'anchor', key, 'expected a layer name or anchor')
        const name = typeof value === 'string' ? value : value.layer
        id(name, key)
        const source = index.get(name)
        check(source !== undefined, key, 'missing layer ' + name)
        if (incoming[i].has(source)) continue
        incoming[i].set(source, key)
        outgoing[source].push(i)
      }
    if (!incoming[i].size) ready.push(i)
  }
  for (let i = 0; i < ready.length; i++) {
    const source = ready[i]
    for (const target of outgoing[source]) {
      incoming[target].delete(source)
      if (!incoming[target].size) ready.push(target)
    }
  }
  if (ready.length !== layers.length) {
    // A blocked dependant can precede the actual cycle. Follow unresolved
    // edges until a repeated node identifies the cycle and its closing edge.
    const seen = new Map<number, number>()
    const names: string[] = []
    let node = incoming.findIndex(deps => deps.size > 0)
    let path = '/layers'
    while (!seen.has(node)) {
      seen.set(node, names.length)
      names.push(layers[node].id)
      const edge = incoming[node].entries().next().value!
      node = edge[0]
      path = edge[1]
    }
    const cycle = names.slice(seen.get(node))
    cycle.push(layers[node].id)
    fail(path, 'dependency cycle ' + cycle.join(' -> '))
  }
  return Object.freeze(ready.map(i => layers[i]))
}
