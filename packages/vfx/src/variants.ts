export {
  inspectMaterialVariants,
  planMaterialVariants,
  statelessVariantPlans,
  type MaterialVariantUse,
  type MaterialVariantGroup,
  type MaterialVariantReport,
  type MaterialVariantPlans,
} from './analysis/material-plan.ts'
export {
  captureVariantBudget,
  variantBudgetKeys,
  type MaterialVariantBudget,
  type MaterialVariantSite,
} from './analysis/variants.ts'
export * from './analysis/shaders.ts'
export * from './analysis/profile.ts'
export * from './analysis/workload.ts'
export {
  inspectVariantProjects,
  affectedMaterialVariants,
  compareMaterialVariants,
  type MaterialDependencies,
  type VariantPart,
  type VariantProject,
  type VariantChange,
  type VariantGrowthBudget,
} from './analysis/dependencies.ts'
