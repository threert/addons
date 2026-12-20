export { DEFAULT_SIMULATION_HZ, DEFAULT_STEP } from './timing.ts'
export { withMaterialSpecs, snapshotSpec } from './materials.ts'
export { scalarUnits } from './material-types.ts'
export { compileEffect, compileLibrary } from './compiler.ts'
export {
  worldTransform,
  transformPoint,
  transformVector,
  composeTransform,
  composeRotation,
  createPath,
} from './spatial/index.ts'
export { compileSurfaces, createSurfaces } from './surfaces/index.ts'
export { compileSimulation, createSimulation } from './simulation/index.ts'
export { sampleHistory } from './history.ts'
export { outputsOf } from './renderers/index.ts'
export { VfxPlayer, type PlayerOptions } from './player.ts'
export { EffectError } from './error.ts'
export type * from './types.ts'
export type { Motion, MotionSample } from './motion.ts'
export type { Sweep } from './execution/sweep.ts'
export type { DeviceRequirements } from './device-contract.generated.ts'
export {
  planWeaponRibbons,
  type WeaponRibbonPlan,
  type WeaponRibbonOptions,
} from './execution/weapon-ribbons.ts'
export {
  executionLimitKeys,
  planEmitter,
  planExecution,
  planLibraryExecution,
  planMotion,
} from './execution/index.ts'
export type * from './execution/index.ts'
export * from './shared/index.ts'
export {
  compileDataRead,
  compileEmitterData,
  type DataContext,
  type EmitterPlan,
  type Reader,
} from './data/index.ts'
export {
  materialStreamUsage,
  materialCompatibility,
  type MaterialCompatibility,
  type MaterialDiagnostic,
  type MaterialTarget,
} from './compatibility.ts'
export {
  materialDomains,
  type MaterialDomain,
  materialOutputs,
  materialSemantics,
  blendFactors,
  blendOperations,
  depthComparisons,
  blendStates,
  materialRenderState,
} from './material-contract.generated.ts'
export { validateRenderState } from './render-state.ts'
export * from './variants.ts'
export * from './burst-service/index.ts'
export * from './stateless/index.ts'
export { stableParticleOrder } from './sorting/index.ts'
export * from './stages/index.ts'
export * from './behaviors/index.ts'
export * from './fluid/index.ts'
export * from './passes/index.ts'
export * from './quality/performance.ts'
export * from './diagnostics/index.ts'
export * from './collection.generated.ts'
export type { GpuSurfaceLayout } from './surfaces/device.ts'
export { poolOrderCost, type PoolOrderPolicy, type PoolMeshSelection } from './sorting/pool.ts'
export type { PoolInputPlan, InputTable, HostRead } from './execution/inputs.ts'
export type { PoolOutputPlan } from './execution/outputs.ts'
