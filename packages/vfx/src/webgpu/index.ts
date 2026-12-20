export { DEFAULT_SIMULATION_HZ, DEFAULT_STEP } from '../timing.ts'
export { withMaterialPrograms, createProgramResources } from './program.ts'
export type { MaterialContext, MaterialProgram } from './program.ts'
export { VfxRuntime, type LoadOptions, type Playback } from './runtime.ts'
export { createRenderer, type VfxRenderer, type DrawStats } from './renderer.ts'
export { loadResources, type StaticResources, type Library } from './assets.ts'
export { prewarmRenderer, type WarmupOptions, type WarmupReport } from './prewarm.ts'
export * from './anchors/index.ts'
export * from './fluid/index.ts'
export * from './behaviors/index.ts'
export * from './adaptive-quality.ts'
export * from './burst-service/index.ts'
export * from './stateless/index.ts'
export type { StatelessFrameStats, StatelessEntry } from './stateless/runtime.ts'
export * from './stateless-effect.ts'
export type { PoolBatchStats } from './pool/submissions.ts'
export { threeBinding } from './poseAdapter.ts'
export { threeSurface, type ThreeSurfaceOptions } from './surfaceAdapter.ts'
export { deviceCapabilities } from './compute.ts'
export type * from './contracts.ts'
export type { QualityStats, QualityKind, QualityLimits } from '../quality/index.ts'
export { threeDepthSurface, type ThreeDepthOptions, type DepthPixels } from './depthSurface.ts'
export * from './pool/index.ts'
export { createGpuSdfSurface, createGpuSkinSurface } from './sampling/index.ts'
export type * from './sampling/types.ts'
export { universalProgram } from './materials/universal.ts'
export { universalSpec } from './materials/spec.ts'
export {
  createMaterialPool,
  type MaterialPool,
  type MaterialDrawView,
  type MaterialPoolOptions,
} from './pool-material.ts'
export {
  materialStreamUsage,
  materialCompatibility,
  type MaterialCompatibility,
  type MaterialDiagnostic,
  type MaterialTarget,
} from '../compatibility.ts'
export {
  materialDomains,
  materialOutputs,
  materialSemantics,
  blendFactors,
  blendOperations,
  depthComparisons,
  blendStates,
  materialRenderState,
} from '../material-contract.generated.ts'
export { validateRenderState } from '../render-state.ts'
export type * from '../material-contract.generated.ts'
export { applyRenderState } from './render-state.ts'
export * from '../variants.ts'
export * from './performance/index.ts'
export * from './passes/index.ts'
export * from './stages/index.ts'
export * from './events/index.ts'
export * from './diagnostics/index.ts'
export * from './materials/passes.ts'
export * from './channels/index.ts'
export * from './cache/index.ts'
export * from './analysis/index.ts'
export {
  createPoolOrder,
  type PoolOrder,
  type PoolOrderFrame,
  type PoolOrderOptions,
} from './sorting/pool.ts'
