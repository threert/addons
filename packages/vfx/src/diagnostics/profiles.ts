import { EffectError, child } from '../error.ts'
import { record } from '../source.ts'
import { outputsOf } from '../renderers/index.ts'

import type { EffectProgram } from '../types.ts'
import type { ExplainOptions } from './explain.ts'

const profileKeys = ['vertices', 'attributes', 'streams', 'channelBursts'] as const
type ProfileKey = (typeof profileKeys)[number]

// A library profile can describe more than one root. Project its mesh and
// part-relative vertex hints onto each root, rejecting unused keys once.
export function projectExecutionProfiles(
  programs: ReadonlyMap<string, EffectProgram>,
  options: ExplainOptions,
) {
  const result = new Map<EffectProgram, ExplainOptions>()
  const keys = profileKeys.filter(k => options[k] !== undefined)
  const base = (key: ProfileKey) => (key === 'channelBursts' ? '/channelBursts' : '/execution/' + key)
  if (!keys.length || programs.size === 1) return result
  const unused = new Map<ProfileKey, Set<string>>()
  for (const key of keys) {
    record(options[key], base(key))
    unused.set(key, new Set(Object.keys(options[key]!)))
  }
  for (const program of programs.values()) {
    const projected = { ...options },
      meshes = new Set(program.resources.meshes),
      vertices = new Set<string>(),
      effects = new Set<string>()
    function collect(p: EffectProgram, prefix: string) {
      effects.add(p.definition.id)
      for (const [name, layer] of Object.entries(p.layers))
        if (layer.type === 'emitter') {
          vertices.add(prefix + name)
          for (const [id] of outputsOf(layer.settings)) vertices.add(prefix + name + '/' + id)
        }
      for (const { key, program: part } of Object.values(p.parts)) collect(part, prefix + key + '/')
    }
    if (options.vertices || options.channelBursts) collect(program, '')
    for (const key of keys) {
      const names = key === 'vertices' ? vertices : key === 'channelBursts' ? effects : meshes
      const values = options[key]!
      const entries: [string, unknown][] = []
      for (const name of names)
        if (Object.hasOwn(values, name)) {
          unused.get(key)!.delete(name)
          entries.push([name, values[name]])
        }
      Object.assign(projected, { [key]: Object.fromEntries(entries) })
    }
    result.set(program, projected)
  }
  for (const [key, names] of unused)
    for (const name of names) throw new EffectError(child(base(key), name), 'unknown library profile entry')
  return result
}
