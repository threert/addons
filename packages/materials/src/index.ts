export * from './custom/index.ts'
export { LavaMaterial, type LavaOptions } from './factory.ts'
export { RockMaterial, type RockOptions } from './factory.ts'
export { DissolveMaterial, type DissolveOptions } from './factory.ts'
export { EnergyMaterial, type EnergyOptions } from './factory.ts'
export { CrystalMaterial, type CrystalOptions } from './factory.ts'
export { FabricMaterial, type FabricOptions } from './factory.ts'
export { SkinMaterial, type SkinOptions } from './factory.ts'
export type { FabricPreset, LibraryMaterial } from './factory.ts'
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
export { MaterialTextures, type MaterialTextureLease } from './material-textures.ts'
export type { MaterialTextureSlot, TextureSlots } from './texture-slots.ts'
export type * from './program-types.ts'
