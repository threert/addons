import type * as T from 'three/webgpu'
import {
  prepareVariantBuild,
  variantBuildReport,
  variantBudgets,
  type VariantProfile,
} from '../../analysis/profile.ts'
import { check } from '../../error.ts'
import type { MaterialShaderBudget } from '../../analysis/shaders.ts'
import type { MaterialProgramSpec } from '../../types.ts'
import { loadResourceSubset, type ResourceSelection, type StaticResources } from '../assets.ts'
import { nativeBackend } from '../backend.ts'
import { deviceCapabilities } from '../compute.ts'
import {
  createProgramResources,
  withMaterialPrograms,
  fitMaterialProgram,
  type MaterialProgram,
} from '../program.ts'
import { releaseDrawResources } from '../release.ts'

function textures(spec: MaterialProgramSpec, names: Set<string>) {
  for (const slot of Object.values(spec.textures ?? {})) names.add(slot.resource)
  for (const res of spec.render.resources)
    if (res.kind === 'texture' && res.owner === 'library') names.add(res.id)
}
function subset<V>(map: ReadonlyMap<string, V>, keys: ReadonlySet<string>) {
  const kept = new Map<string, V>()
  for (const key of keys) if (map.has(key)) kept.set(key, map.get(key)!)
  return kept
}

/** Restrict prewarm to retained images. The host continues to own every
 * supplied asset, including the ones still referenced by this generation. */
function borrow(
  base: StaticResources,
  pick: ResourceSelection,
  budget?: MaterialShaderBudget,
): StaticResources {
  for (const name of base.programs.keys()) pick.catalog.add(name)
  const programs = subset(base.programs, pick.materials),
    materials = subset(base.materials, pick.materials)
  const images = new Set(pick.textures)
  const specs = subset(base.resources.materials, pick.materials)
  for (const [key, program] of programs) {
    const selected = fitMaterialProgram(program, budget)
    if (selected !== program) {
      programs.set(key, selected)
      specs.set(key, selected.spec)
    }
    textures(selected.spec, images)
  }
  const meshes = subset(base.meshes, pick.meshes),
    maps = subset(base.textures, images)
  const resources = { ...base.resources, materials: specs, meshes: new Set(meshes.keys()) }
  let disposed = false
  return {
    programs,
    materials,
    meshes,
    textures: maps,
    resources,
    quad: base.quad,
    get disposed() {
      return disposed || base.disposed
    },
    dispose() {
      if (disposed) return
      disposed = true
      programs.clear()
      materials.clear()
      meshes.clear()
      maps.clear()
      resources.materials.clear()
      resources.meshes.clear()
    },
  }
}

/** The runtime has already snapshotted documents, programs and profile.
 * Only a successful return transfers the resource owner to the caller. */
export async function prepareVariantLibrary(
  inputs: readonly unknown[],
  source: string | readonly string[] | StaticResources | undefined,
  bindings: readonly MaterialProgram[],
  profile: VariantProfile | undefined,
  renderer: T.WebGPURenderer,
  signal: AbortSignal,
  hostBudget?: MaterialShaderBudget,
) {
  signal.throwIfAborted()
  if (profile) {
    if (!renderer.initialized) await renderer.init()
    signal.throwIfAborted()
    check(nativeBackend(renderer), '/renderer', 'WebGPU is required')
  }
  const build = profile && prepareVariantBuild(inputs, profile, deviceCapabilities(renderer))
  const images = new Set<string>()
  const pick = build && {
    materials: new Set(build.materials),
    meshes: new Set(build.meshes),
    textures: images,
    catalog: new Set(bindings.map(p => p.spec.id)),
  }
  const { materialBudget } = variantBudgets(build, undefined, undefined, hostBudget)
  const selected = (pick ? bindings.filter(p => pick.materials.has(p.spec.id)) : bindings).map(p =>
    fitMaterialProgram(p, materialBudget),
  )
  if (pick) for (const program of selected) textures(program.spec, images)
  let resources: StaticResources, owned: { dispose(): void } | undefined
  try {
    if (source === undefined) resources = owned = createProgramResources(selected)
    else {
      if (typeof source === 'string' || Array.isArray(source)) {
        resources = owned = await loadResourceSubset(source, signal, pick)
      } else {
        const base = source as StaticResources
        check(base && !base.disposed, '/assets', 'expected live static resources')
        // A budget can also be supplied directly to replace(), with no
        // profile. Never replace programs in the original borrowed maps.
        const selection =
          pick ??
          (materialBudget && [...base.programs.values()].some(p => p.lobeCount !== undefined)
            ? {
                materials: new Set(base.resources.materials.keys()),
                meshes: new Set(base.meshes.keys()),
                textures: new Set(base.textures.keys()),
                catalog: new Set<string>(),
              }
            : undefined)
        resources = selection ? (owned = borrow(base, selection, materialBudget)) : base
      }
      signal.throwIfAborted()
      check(!resources.disposed, '/assets', 'expected live static resources')
      if (selected.length) {
        const loaded = owned
        const view = withMaterialPrograms(resources, selected)
        resources = view
        owned = {
          dispose() {
            releaseDrawResources([view, loaded])
          },
        }
      }
    }
    signal.throwIfAborted()
    return {
      resources,
      owned,
      build,
      materialBudget,
      report: build && variantBuildReport(build, pick?.catalog),
    }
  } catch (error) {
    return releaseDrawResources([owned], error)
  }
}
