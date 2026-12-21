import { z } from 'zod'
import { conditional } from './constraints.ts'
import { nonemptyNames } from './core.ts'
import { displacementSpaces, interpolationModes } from '@threert/materials/authoring'

const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 }
function checkWidth(value: unknown, width: number, context: z.RefinementCtx) {
  const actual = typeof value === 'number' ? 1 : Array.isArray(value) ? value.length : undefined
  if (actual !== undefined && actual !== width) {
    context.addIssue({
      code: 'custom',
      path: ['value'],
      message: width === 1 ? 'This output requires a scalar.' : `This output requires ${width} components.`,
    })
  }
}
function literalWidth(field: string, name: string, width: number) {
  const literal = width === 1 ? { type: 'number' } : { type: 'array', minItems: width, maxItems: width }
  return conditional(
    { type: 'object', properties: { [field]: { const: name } }, required: [field] },
    { type: 'object', properties: { value: { anyOf: [{ type: 'object' }, literal] } } },
  )
}

/** References are resolved by the composition checker after imports. The
 * schema also constrains literal widths without evaluating a graph. */
export function vertexSchema(value: z.ZodType) {
  const displacement = z
    .strictObject({
      space: z.enum(displacementSpaces),
      value,
      limit: z
        .float32()
        .min(2 ** -149)
        .describe('Maximum world-space displacement in meters.'),
    })
    .superRefine((entry, context) => checkWidth(entry.value, entry.space === 'normal' ? 1 : 3, context))
    .meta({
      allOf: displacementSpaces.map(space => literalWidth('space', space, space === 'normal' ? 1 : 3)),
    })
  const varying = z
    .strictObject({
      type: z
        .enum(['float', 'vec2', 'vec3', 'vec4'])
        .exactOptional()
        .describe('Inferred from value. Supply a type to check the output width explicitly.'),
      interpolation: z
        .enum(interpolationModes)
        .exactOptional()
        .describe('Defaults to perspective-correct interpolation.'),
      value,
    })
    .superRefine((entry, context) => {
      if (entry.type !== undefined) checkWidth(entry.value, widths[entry.type], context)
    })
    .meta({ allOf: Object.entries(widths).map(([type, width]) => literalWidth('type', type, width)) })
  return z
    .strictObject({
      displacement: displacement.exactOptional(),
      varyings: nonemptyNames(varying)
        .exactOptional()
        .describe('Named vertex outputs. Read them from the fragment stage with a varying reference.'),
    })
    .refine(entry => Object.keys(entry).length > 0, 'The vertex stage requires at least one output.')
    .meta({
      minProperties: 1,
      description: 'World-space displacement and custom interpolated outputs from the mesh vertex stage.',
    })
}
