export * from './nodes.ts'
export * from './catalog.ts'
export { LavaMaterial, type LavaOptions } from './factory.ts'
export { RockMaterial, type RockOptions } from './factory.ts'
export { DissolveMaterial, type DissolveOptions } from './factory.ts'
export { EnergyMaterial, type EnergyOptions } from './factory.ts'
export { CrystalMaterial, type CrystalOptions } from './factory.ts'
export { FabricMaterial, type FabricOptions } from './factory.ts'
export { SkinMaterial, type SkinOptions } from './factory.ts'
export type { FabricPreset, LibraryMaterial } from './factory.ts'
export * from './scene/index.ts'
export * from './volume/index.ts'
export * from './bsdf/index.ts'
export { createMaterialLibrary, type MaterialLibrary } from './library.ts'
export * from './diffusion/index.ts'
export { createCompositionPreview, type CompositionPreviewTarget } from './composition/preview.ts'
export { createMaterialProgram, type CatalogMaterialProgram } from './program.ts'
export type * from './program-types.ts'
export { MaterialProgramCache, createMaterialProgramCache, type MaterialLease } from './program-cache.ts'
export { floatInput, validateContext } from './program-inputs.ts'
import { instantiate, type LibraryMaterial } from './factory.ts'
import { describe, validatePreset, type Preset } from './catalog.ts'

export function createMaterial(preset: unknown, attributes?: readonly string[]): LibraryMaterial {
  const { type, inputs } = validatePreset(preset, attributes)
  return instantiate[type](inputs)
}

export function toPreset(instance: LibraryMaterial): Preset {
  const type = (instance.constructor as { id?: string }).id
  const entry = describe(type ?? '')
  const inputs = Object.fromEntries(Object.keys(entry.parameters).map(k => [k, Reflect.get(instance, k)]))
  return validatePreset({ type, inputs })
}
export { GarmentMaterial, type GarmentLayer, type GarmentOptions } from './garment.ts'
export { PortraitMaterial, type PortraitOptions } from './portrait.ts'
export {
  bindMaterials,
  listMaterialSlots,
  MaterialBindingError,
  type MaterialSlot,
  type MaterialBindingRule,
  type MaterialSlotBinding,
  type MaterialBindingErrorCode,
} from './bindings.ts'
export {
  LayeredMaterial,
  blend,
  maskTexture,
  standardLayer,
  type Mask,
  type Surface,
  type SurfaceLayer,
  type SurfaceProgram,
} from './layering.ts'
export { createLayerStack, type LayerStack, type LayerSource, type LayerStep } from './stack.ts'
export * from './collection.generated.ts'
export * from './passes/index.ts'
export { MaterialTextures, type MaterialTextureLease, acquireTextures } from './material-textures.ts'
export type { MaterialTextureSlot, TextureSlots } from './texture-slots.ts'
export * from './composition/index.ts'
export { createGlobalInputs, type GlobalInputs, type GlobalInputBindings } from './global-inputs.ts'
export { evaluateExpressions } from './composition/expression-runtime.ts'
