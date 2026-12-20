/** Shared value-only names for authoring, the planner and WebGPU prewarm. */
export const executionLimitKeys = Object.freeze([
  'maxBufferSize',
  'maxStorageBufferBindingSize',
  'maxStorageBuffersPerShaderStage',
  'maxComputeWorkgroupsPerDimension',
  'maxComputeWorkgroupSizeX',
  'maxComputeInvocationsPerWorkgroup',
  'maxSampledTexturesPerShaderStage',
  'maxTextureDimension2D',
  'maxTextureDimension3D',
  'maxVertexAttributes',
  'maxVertexBuffers',
  'maxVertexBufferArrayStride',
  'maxInterStageShaderVariables',
  'maxBindGroups',
  'maxBindingsPerBindGroup',
  'maxComputeWorkgroupStorageSize',
  'maxDynamicUniformBuffersPerPipelineLayout',
  'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize',
] as const)

export type DeviceRequirements = Readonly<
  Partial<{ webgpu: boolean; compute: boolean } & Record<(typeof executionLimitKeys)[number], number>>
>

export const variantBudgetKeys = Object.freeze([
  'shaders',
  'pipelines',
  'materials',
  'shadersPerFamily',
  'pipelinesPerFamily',
  'texturesPerShader',
  'sceneInputsPerShader',
  'transparentUses',
  'transparentInstances',
  'sortedUses',
] as const)
export type MaterialVariantBudget = Readonly<Partial<Record<(typeof variantBudgetKeys)[number], number>>>

export const shaderBudgetKeys = Object.freeze([
  'pipelines',
  'pipelinesPerTarget',
  'modules',
  'wgslBytes',
  'wgslBytesPerStage',
  'texturesPerStage',
  'samplersPerStage',
  'bindingsPerStage',
  'storageBuffersPerStage',
  'textureReadsPerVertex',
  'textureReadsPerFragment',
] as const)
export type ShaderBudget = Readonly<Partial<Record<(typeof shaderBudgetKeys)[number], number>>>

/** lobes counts independent reflection lobes in a declared layered material.
 * Other programs contribute zero, including ordinary physical materials. */
export const materialShaderBudgetKeys = Object.freeze([
  ...shaderBudgetKeys,
  'draws',
  'drawsPerTarget',
  'transparentDraws',
  'lobes',
] as const)
export type MaterialShaderLimits = Readonly<
  Partial<Record<(typeof materialShaderBudgetKeys)[number], number>>
>
export interface MaterialShaderBudget {
  /** Each measured material, including draws without a linked id. */
  readonly each?: MaterialShaderLimits
  /** Additional ceilings on final material ids after substitution. */
  readonly materials?: Readonly<Record<string, MaterialShaderLimits>>
}

/** Requirements are minimum device limits. Tiers are ordered by preference. */
export interface VariantTier {
  readonly id: string
  readonly requires?: DeviceRequirements
  /** Per effect, retain these layers plus signal producers and channel publishers.
   * Effects omitted from this table keep all their layers. */
  readonly keepLayers?: Readonly<Record<string, readonly string[]>>
  /** Direct material id substitutions before geometry and binding checks. */
  readonly materials?: Readonly<Record<string, string>>
  readonly variantBudget?: MaterialVariantBudget
  readonly shaderBudget?: ShaderBudget
  readonly materialBudget?: MaterialShaderBudget
}
export interface VariantProfile {
  /** Only these roots are playable. Referenced children remain internal. */
  readonly entries?: readonly string[]
  readonly tiers?: readonly VariantTier[]
  /** Pin one declared tier. Pinning never bypasses a device requirement. */
  readonly tier?: string
}
