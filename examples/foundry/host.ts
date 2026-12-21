import { createMaterialLibrary, type CompositionAssets } from '@threert/materials/programs'
import { type MaterialRenderOptions, type MaterialTextures } from '@threert/materials'
import { type CatalogTextureBindings } from '@threert/materials/catalog'
import {
  ParameterCollection,
  prepareVariantBuild,
  captureVariantProfile,
  variantBuildReport,
  captureMaterialBudget,
  materialLobeLimit,
  EffectError,
  type MaterialShaderBudget,
  type VariantProfile,
  type ExecutionCapabilities,
  type ParameterLayout,
  type EffectDefinition,
  type FieldSource,
} from '@threert/vfx'
import type { LoadOptions, MaterialProgram, VfxRuntime } from '@threert/vfx/webgpu'

/** Use a document checked by @threert/authoring before loading it in the game. */
export interface LibraryDocument {
  readonly globals?: ParameterLayout
  readonly materialAssets?: CompositionAssets
  readonly materials: Readonly<
    Record<string, { source: unknown; render?: MaterialRenderOptions; textures?: CatalogTextureBindings }>
  >
  readonly effects: readonly EffectDefinition[]
}

/** Host-side wiring. Each package remains usable without the other. */
export function prepareLibrary(document: LibraryDocument, table?: MaterialTextures) {
  return createPrograms(document, table)
}
function createPrograms(document: LibraryDocument, table?: MaterialTextures, budget?: MaterialShaderBudget) {
  const limits = captureMaterialBudget(budget)
  const globals = document.globals && new ParameterCollection(document.globals)
  const library = createMaterialLibrary(document.materials, document.materialAssets, table)
  const programs: MaterialProgram[] = Object.keys(document.materials).map(id => {
    const program = library.programs[id]
    const cap = materialLobeLimit(limits, id)
    if (!cap || program.lobeCount === undefined || cap.limit >= program.lobeCount) return program
    if (!cap.limit || !program.withMaxLobes)
      throw new EffectError(cap.pointer, `${id} cannot satisfy a budget of ${cap.limit} lobes`)
    return program.withMaxLobes(cap.limit)
  })
  return {
    programs,
    globals,
    load(world: VfxRuntime, options: Omit<LoadOptions, 'programs' | 'globals'>) {
      return world.replace(document.effects, { ...options, programs, globals })
    },
  }
}

/** Resolve an entry set before creating programs. A low-detail library can
 * omit textures used only by its high tier. The runtime rechecks the pinned
 * tier against the real device before allocation. */
export function selectLibrary(
  document: LibraryDocument,
  profile: VariantProfile,
  capabilities: Partial<ExecutionCapabilities>,
) {
  const captured = captureVariantProfile(profile)
  if (!captured) throw new EffectError('/variantProfile', 'expected a variant profile')
  const selected = prepareVariantBuild(document.effects, captured, capabilities)
  const variantProfile = selected.tier ? { ...captured, tier: selected.tier } : captured
  const build = variantBuildReport(selected, Object.keys(document.materials))
  const keep = new Set(selected.materials)
  const materials = Object.fromEntries(Object.entries(document.materials).filter(([key]) => keep.has(key)))
  const source = structuredClone({ ...document, materials })
  return {
    build,
    prepare(table?: MaterialTextures) {
      const { programs, globals } = createPrograms(source, table, selected.materialBudget)
      return {
        programs,
        globals,
        async load(world: VfxRuntime, options: Omit<LoadOptions, 'programs' | 'globals' | 'variantProfile'>) {
          const result = await world.replace(source.effects, {
            ...options,
            programs,
            globals,
            variantProfile,
          })
          const actual = result.build
          if (!actual) throw Error('Missing variant build report')
          const ids = new Set([...build.pruned.materials, ...actual.pruned.materials])
          return { ...result, build: { ...actual, pruned: { ...actual.pruned, materials: [...ids].sort() } } }
        },
      }
    },
  }
}

export function furnace(x: number): FieldSource {
  return { id: 'catalyst', field: 'furnace', position: [x, 0, 0], radius: 0.5, value: 1 }
}

export function heatPair(world: VfxRuntime, x = -0.75) {
  return world.play('HeatedPair', { data: { fields: [furnace(x)] } })
}
