/** Renderer-independent primitives for schema tooling and document validation. */
export { bsdfGlassControl } from './bsdf/glass.ts'
export {
  BSDF_FORMAT,
  bsdfLimits,
  bsdfOperand,
  inspectBsdfProgram,
  type MaterialBsdf,
  type BsdfRGB,
} from './bsdf/plan.ts'
export { catalog, INSTANCE_FORMAT } from './catalog-data.ts'
export { readParameters } from './composition/checks.ts'
export { checkTextureInput, lowerFragmentGraph, splitGraphOptions } from './composition/graph.ts'
export { physicalControl } from './composition/physical.ts'
export {
  COMPOSITION_ASSET_FORMAT,
  COMPOSITION_FORMAT,
  compositionAssetKinds,
  compositionChannels,
  compositionFunctions,
  compositionInputs,
  compositionLimits,
  compositionOperators,
  displacementSpaces,
  inspectCompositionProgram,
  interpolationModes,
  iridescenceThicknessBounds,
  surfaceAttributes,
  unlitAttributes,
  validateCompositionAssets,
  type CompositionAsset,
  type CompositionAssets,
  type MaterialComposition,
} from './composition/plan.ts'
export { fragmentInputs } from './composition/types.ts'
export { resolveDiffusion } from './diffusion/profile.ts'
export { functionCatalog, type FunctionDescriptor } from './functions/catalog.ts'
export { copyJSON } from './instance-source.ts'
export { MaterialError, plain, pointer } from './parameters.ts'
export { checkRenderOptions } from './render-check.generated.ts'
export { readTextureSlots } from './texture-slots.ts'
