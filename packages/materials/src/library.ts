import { plain, MaterialError } from './parameters.ts'
import { copyJSON } from './instance-source.ts'
import { checkTextures, type MaterialTextures } from './material-textures.ts'
import { names, object } from './composition/checks.ts'
import { validateCompositionAssets, COMPOSITION_FORMAT, type CompositionAssets } from './composition/plan.ts'
import { createCompositionProgram, type CompositionProgram } from './composition/factory.ts'
import { createBsdfProgram, BSDF_FORMAT } from './bsdf/index.ts'
import { createMaterialProgram } from './program.ts'
import type { MaterialProgram, MaterialProgramOptions } from './program-types.ts'

/** Replacing files prepares an independent snapshot. Existing materials keep
 * their leases and are retired by their owners at the usual draw boundary. */
export interface MaterialLibrary<P extends MaterialProgram = MaterialProgram> {
  readonly assets: CompositionAssets
  readonly programs: Readonly<Record<string, P>>
  readonly changed: readonly string[]
  replaceAssets(assets: unknown): MaterialLibrary<P>
}

function assetKey(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    plain(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map(k => [k, v[k]]),
        )
      : v,
  )
}

function linkLibrary<P extends MaterialProgram>(
  materials: unknown,
  assets: unknown,
  table: MaterialTextures | undefined,
  build: (source: unknown, options: MaterialProgramOptions, assets: CompositionAssets) => P,
  catalog: boolean,
): MaterialLibrary<P> {
  const sources = names(copyJSON(materials, '/materials'), '/materials')
  const ids = Object.keys(sources).sort()
  function link(raw: unknown, previous?: MaterialLibrary<P>): MaterialLibrary<P> {
    const assets = validateCompositionAssets(raw)
    const dirty = new Set<string>()
    if (previous)
      for (const [id, old] of Object.entries(previous.assets)) {
        if (!assets[id] || assetKey(old) !== assetKey(assets[id])) dirty.add(id)
      }
    const changed: string[] = []
    const programs: Record<string, P> = {}
    for (const id of ids) {
      const path = '/materials/' + id
      const { source, ...options } = object(
        sources[id],
        path,
        catalog ? ['source', 'render', 'textures'] : ['source', 'render'],
      )
      const old = previous?.programs[id]
      try {
        if (old && (old.spec.dependencies ?? []).every(key => !dirty.has(key))) {
          if (old.spec.textures) checkTextures(old.spec.textures, table)
          programs[id] = old
        } else {
          programs[id] = build(source, { ...options, id }, assets)
          changed.push(id)
        }
      } catch (error) {
        if (!(error instanceof MaterialError) || error.path.startsWith('/assets/')) throw error
        const suffix = error.path.startsWith('/options/') ? error.path.slice(8) : '/source' + error.path
        throw new MaterialError(error.code, path + suffix, error.received, error.expected, error.hint)
      }
    }
    const result: MaterialLibrary<P> = Object.freeze({
      programs: Object.freeze(programs),
      changed: Object.freeze(changed),
      assets,
      replaceAssets: (next: unknown) => link(next, result),
    })
    return result
  }
  return link(assets)
}

/** Prepare all families against the same asset snapshot. Only programs that
 * depend on an edited function or mask are relinked by replaceAssets(). */
export function createMaterialLibrary(
  materials: unknown,
  assets: unknown = {},
  table?: MaterialTextures,
): MaterialLibrary {
  return linkLibrary(
    materials,
    assets,
    table,
    (source, options, shared) => {
      const format = plain(source) ? source.format : undefined
      if (format === COMPOSITION_FORMAT)
        return createCompositionProgram(source, { ...options, assets: shared }, table)
      if (format === BSDF_FORMAT) return createBsdfProgram(source, { ...options, assets: shared }, table)
      return createMaterialProgram(source, options, table)
    },
    true,
  )
}

export type CompositionLibrary = MaterialLibrary<CompositionProgram>

/** Typed variant for tables containing only attribute graphs. */
export function createCompositionLibrary(
  materials: unknown,
  assets: unknown,
  table?: MaterialTextures,
): CompositionLibrary {
  return linkLibrary(
    materials,
    assets,
    table,
    (source, options, shared) => createCompositionProgram(source, { ...options, assets: shared }, table),
    false,
  )
}
