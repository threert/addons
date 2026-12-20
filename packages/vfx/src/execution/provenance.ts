import type { EffectProgram } from '../types.ts'

/** Device-generated listeners preserve the scheduler's textual event identity.
 * Each additional generation prepends another "$particle/<effect>/" before
 * the original burst id. Keep just one incremental hash per reachable depth. */
export const provenanceKey = Symbol('particle event identity')
export interface Provenance {
  /** True for a connected authored particle event graph. A channel-only
   * subscriber still follows the world clock. */
  readonly cohort?: boolean
  readonly depth: number
  readonly prefix: string
  readonly tracks: readonly string[]
  readonly columns: number
  readonly commandWords: number
  readonly extraEventWords: number
}
const plans = new WeakMap<EffectProgram, ReadonlyMap<string, Provenance>>()

function analyze(p: EffectProgram) {
  const children = new Map<string, Set<string>>(),
    incoming = new Map<string, Set<string>>()
  for (const [key, layer] of Object.entries(p.simulation?.layers ?? {})) {
    for (const name of [layer.onBirth, layer.onDeath, layer.contact?.signal]) {
      if (!name) continue
      for (const track of p.listeners[name] ?? []) {
        if (track.rule.kind !== 'burst') continue
        const target = track.rule.layer
        if (!children.has(key)) children.set(key, new Set())
        if (!incoming.has(target)) incoming.set(target, new Set())
        children.get(key)!.add(target)
        incoming.get(target)!.add(track.key)
      }
    }
  }
  const prefix = '$particle/' + p.definition.id + '/'
  const result = new Map<string, Provenance>()
  // Simulation compilation established an acyclic listener graph.
  function visit(key: string): number {
    const known = result.get(key)
    if (known) return known.depth
    let depth = 0
    for (const child of children.get(key) ?? []) depth = Math.max(depth, 1 + visit(child))
    const tracks = Object.freeze(Array.from(incoming.get(key) ?? []))
    // Particle-local index and contact ordinal, followed by prefix hashes.
    // A command holds either host prefix hashes or a listener's "/key/0@".
    // A nested event id contains the launch time of its immediate parent.
    // Whole seconds and remaining microseconds avoid float clock rounding.
    const clock = depth > 1 ? 2 : 0
    let words = depth + clock
    if (depth) for (const track of tracks) words = Math.max(words, track.length + 4)
    // Reserve the last lane for the number of completed cohort steps.
    // All edges carry an integer event timestamp, even the final generation.
    const columns = Math.ceil((3 + depth + clock) / 4),
      commandWords = 32 + 4 * Math.ceil(words / 4)
    const extraEventWords = depth ? 2 + depth - 1 : 0
    result.set(
      key,
      Object.freeze({ cohort: true, depth, prefix, tracks, columns, commandWords, extraEventWords }),
    )
    return depth
  }
  for (const key of children.keys()) visit(key)
  return result
}
export function provenance(program: EffectProgram, key: string, listener?: string) {
  let plan = plans.get(program)
  if (!plan) plans.set(program, (plan = analyze(program)))
  const ids = plan.get(key)
  if (!listener || ids?.tracks.includes(listener)) return ids
  const base = ids ?? {
    prefix: '$particle/' + program.definition.id + '/',
    tracks: [],
    depth: 0,
    columns: 1,
    commandWords: 32,
    extraEventWords: 0,
  }
  return Object.freeze({
    ...base,
    tracks: Object.freeze([...base.tracks, listener]),
    commandWords: base.depth
      ? Math.max(base.commandWords, 32 + 4 * Math.ceil((listener.length + 4) / 4))
      : 32,
  })
}
