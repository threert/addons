export {
  warmupEffect,
  profileEffect,
  type EffectProbe,
  type EffectProfile,
  type ProfileOptions,
} from './performance/probe.ts'
export * from './composite/definition.ts'
export * from './composite/player.ts'
export { simulation } from './composite/simulation.ts'
export { defineGeometry } from './geometry/index.ts'
export type { GeometryDefinition, GeometryFrame, GeometrySource } from './geometry/types.ts'
export { defineMotion } from './motion/index.ts'
export type * from './motion/index.ts'
export { anchor, type AnchorSample, type LayerAnchor, type AnchorOffset } from './links/anchor.ts'
export type { AnchorRibbonOptions } from './links/ribbon.ts'
export { blendStates } from '../material-contract.generated.ts'
export { VfxRuntime, type LoadOptions, type Playback } from './runtime.ts'
export { createRenderer, type VfxRenderer, type DrawStats } from './renderer.ts'
export {
  createProgramResources,
  withMaterialPrograms,
  type MaterialContext,
  type MaterialProgram,
} from './program.ts'
export { threeBinding } from './poseAdapter.ts'
export { threeSurface, type ThreeSurfaceOptions } from './surfaceAdapter.ts'
export { deviceCapabilities } from './compute.ts'
export { threeDepthSurface, type ThreeDepthOptions, type DepthPixels } from './depthSurface.ts'
