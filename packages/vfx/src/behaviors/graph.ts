import { check, child } from '../error.ts'
import type { BehaviorGraph, BehaviorInput, BehaviorModule, BehaviorUse } from './types.ts'

/** Bounds apply after sharing dependencies. A deep diamond must never expand
 * into a tree of duplicated shader instructions. */
export function compileBehaviorGraph(
  modules: Readonly<Record<string, BehaviorModule>>,
  roots: readonly BehaviorUse[] | string,
  path: string,
): BehaviorGraph {
  const seen = new Map<string, number>()
  const active = new Set<string>()
  const heights: number[] = []
  const steps: BehaviorGraph['steps'][number][] = []
  let edges = 0
  let neighborhood: string | undefined

  function inputs(refs: readonly BehaviorUse[], at: string, average = false): BehaviorInput[] {
    const total = average ? refs.reduce((sum, ref) => sum + (typeof ref === 'string' ? 1 : ref.weight), 0) : 1
    check(total > 0, at, 'an average needs a positive total weight')
    let directQuery = false
    return refs.map((ref, i) => {
      const key = typeof ref === 'string' ? ref : ref.module
      const p = child(at, i)
      check(Object.hasOwn(modules, key), p, 'unknown behavior module ' + key)
      check(++edges <= 128, p, 'a behavior graph supports at most 128 input edges')
      if (modules[key].kind === 'swarm') {
        check(
          !directQuery && (!neighborhood || neighborhood === key),
          p,
          'only one neighborhood query is allowed per program',
        )
        directQuery = true
        neighborhood = key
      }
      const slot = visit(key, p)
      const weight = (typeof ref === 'string' ? 1 : ref.weight) / total
      return { slot, weight: Math.fround(weight) }
    })
  }

  function visit(key: string, at: string): number {
    const previous = seen.get(key)
    if (previous !== undefined) return previous
    check(!active.has(key), at, 'cyclic behavior dependency on ' + key)
    const module = modules[key]
    let links: BehaviorInput[] = []
    let height = 0
    if (module.kind === 'stack') {
      active.add(key)
      links = inputs(module.use, child('/modules', key) + '/use', module.combine === 'average')
      active.delete(key)
      height = 1 + Math.max(...links.map(link => heights[link.slot]))
      check(height <= 6, at, 'a behavior graph supports at most six nested stacks')
    }
    const slot = steps.length
    check(slot < 32, at, 'a behavior graph supports at most 32 distinct modules')
    seen.set(key, slot)
    heights.push(height)
    steps.push({ id: key, module, inputs: links })
    return slot
  }

  const output = typeof roots === 'string' ? [{ slot: visit(roots, path), weight: 1 }] : inputs(roots, path)
  return { steps, output }
}
