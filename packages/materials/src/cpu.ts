/** Numerical evaluation without a GPU. Callers supply texture samples and pixel footprints. */
export * from './functions/reference.ts'
export { evaluateExpressionValues, type ExpressionValues } from './composition/expression-values.ts'
export { simplifyBsdfValues, type BsdfStackValues } from './bsdf/simplify-values.ts'
