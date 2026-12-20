import { z } from 'zod'
import { id, names, nonemptyNames } from './core.ts'
import {
  executionLimitKeys,
  variantBudgetKeys,
  shaderBudgetKeys,
  materialShaderBudgetKeys,
  type VariantProfile,
} from './variant-types.ts'
export * from './variant-types.ts'

const counter = z.int().nonnegative().exactOptional()
function counters<K extends string>(keys: readonly K[]) {
  return Object.fromEntries(keys.map(key => [key, counter])) as Record<K, typeof counter>
}
const substitutions = names(id).superRefine((pairs, ctx) => {
  for (const [from, to] of Object.entries(pairs))
    if (Object.hasOwn(pairs, to))
      ctx.addIssue({
        code: 'custom',
        path: [from],
        message: 'Expected a final material id without a cycle or chained substitution',
      })
})
export const deviceRequirementsSchema = z.strictObject({
  webgpu: z.boolean().exactOptional(),
  compute: z.boolean().exactOptional(),
  ...counters(executionLimitKeys),
})
export const materialVariantBudgetSchema = z.strictObject(counters(variantBudgetKeys))
export const shaderBudgetSchema = z.strictObject(counters(shaderBudgetKeys))
export const materialShaderLimitsSchema = z.strictObject({
  ...counters(materialShaderBudgetKeys),
  lobes: counter.describe(
    'Limit independent layered reflection lobes before compilation. Zero forbids layered programs.',
  ),
})
export const materialShaderBudgetSchema = z.strictObject({
  each: materialShaderLimitsSchema.exactOptional(),
  materials: names(materialShaderLimitsSchema).exactOptional(),
})
const namedList = <T extends z.ZodType>(schema: T, getId: (item: z.infer<T>) => string, field: string[]) =>
  z
    .array(schema)
    .min(1)
    .superRefine((items, ctx) => {
      const used = new Set<string>()
      items.forEach((item, i) => {
        const key = getId(item)
        if (used.has(key))
          ctx.addIssue({ code: 'custom', path: [i, ...field], message: 'Duplicate id ' + key })
        used.add(key)
      })
    })
    .meta({ uniqueItems: true })
const tier = z.strictObject({
  id,
  requires: deviceRequirementsSchema.exactOptional(),
  keepLayers: nonemptyNames(namedList(id, name => name, []))
    .describe('Keep these layers per effect and their signal and channel producers.')
    .exactOptional(),
  materials: substitutions
    .describe('Direct replacements from a source material id to a final material id.')
    .exactOptional(),
  variantBudget: materialVariantBudgetSchema
    .describe('Offline limits for all retained outputs.')
    .exactOptional(),
  materialBudget: materialShaderBudgetSchema
    .describe('Per-material limits after substitutions. The host may tighten the same limits.')
    .exactOptional(),
  shaderBudget: shaderBudgetSchema.describe('Limits measured during device prewarm.').exactOptional(),
})
const key = (name: string) => ({ type: 'object', required: [name], properties: { [name]: true } })
export const variantProfileSchema = z
  .strictObject({
    entries: namedList(id, name => name, [])
      .describe('Playable entry points. Referenced children are included automatically.')
      .exactOptional(),
    tiers: namedList(tier, t => t.id, ['id'])
      .describe('The first supported tier wins.')
      .exactOptional(),
    tier: id.describe('Pin a tier without bypassing its device requirements.').exactOptional(),
  })
  .superRefine((profile, ctx) => {
    if (!profile.entries && !profile.tiers)
      ctx.addIssue({ code: 'custom', message: 'Expected entry effects or device tiers' })
    if (profile.tier !== undefined && !profile.tiers?.some(t => t.id === profile.tier))
      ctx.addIssue({ code: 'custom', path: ['tier'], message: 'Unknown device tier' })
  })
  .meta({
    title: 'ThreeRT device and material selection',
    anyOf: [key('entries'), key('tiers')],
    dependentRequired: { tier: ['tiers'] },
  }) satisfies z.ZodType<VariantProfile>
