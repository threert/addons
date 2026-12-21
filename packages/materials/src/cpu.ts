/** Numerical evaluation without a GPU. Callers supply texture samples and pixel footprints. */
export * from './functions/reference.ts'
export * from './surfaces/cpu.ts'
export { evaluateExpressionValues, type ExpressionValues } from './composition/expression-values.ts'
export { simplifyBsdfValues, type BsdfStackValues } from './bsdf/simplify-values.ts'
export * from './volume/reference.ts'
export { volumeSampleBudget } from './volume/profile.ts'
