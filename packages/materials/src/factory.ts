import type { MaterialContext } from './program-types.ts'
import type { MaterialId, MaterialInput } from './catalog.ts'
import { LavaMaterial, type LavaOptions } from './lava.ts'
export { LavaMaterial, type LavaOptions }
import { RockMaterial, type RockOptions } from './rock.ts'
export { RockMaterial, type RockOptions }
import { DissolveMaterial, type DissolveOptions } from './dissolve.ts'
export { DissolveMaterial, type DissolveOptions }
import { EnergyMaterial, type EnergyOptions } from './energy.ts'
export { EnergyMaterial, type EnergyOptions }
import { CrystalMaterial, type CrystalOptions } from './crystal.ts'
export { CrystalMaterial, type CrystalOptions }
import { FabricMaterial, type FabricOptions } from './fabric.ts'
export { FabricMaterial, type FabricOptions }
export type { FabricPreset } from './fabric-patterns.ts'
import { SkinMaterial, type SkinOptions } from './skin.ts'
export { SkinMaterial, type SkinOptions }

type FactoryOptions = Readonly<Record<string, MaterialInput>>
export const instantiate = {
  [LavaMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new LavaMaterial(v as LavaOptions, context),
  [RockMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new RockMaterial(v as RockOptions, context),
  [DissolveMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new DissolveMaterial(v as DissolveOptions, context),
  [EnergyMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new EnergyMaterial(v as EnergyOptions, context),
  [FabricMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new FabricMaterial(v as FabricOptions, context),
  [SkinMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new SkinMaterial(v as SkinOptions, context),
  [CrystalMaterial.id]: (v: FactoryOptions, context?: MaterialContext) =>
    new CrystalMaterial(v as CrystalOptions, context),
} as const
export type LibraryMaterial = ReturnType<(typeof instantiate)[MaterialId]>
