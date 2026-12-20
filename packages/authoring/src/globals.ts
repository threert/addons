import { z } from 'zod'
import { nonemptyNames, parameterDefinitionSchema } from './core.ts'
import { ParameterCollection, CollectionError } from './collection.ts'

const shape = nonemptyNames(parameterDefinitionSchema)
// Check raw property descriptors before Zod reads the record. Its normal
// projection drops "__proto__" and can invoke accessors on a host object.
export const parameterCollectionSchema = z.preprocess((input: z.input<typeof shape>, ctx) => {
  try {
    return new ParameterCollection(input).definitions
  } catch (error) {
    if (!(error instanceof CollectionError)) throw error
    const path = error.pointer
      .split('/')
      .slice(2)
      .map(k => k.replaceAll('~1', '/').replaceAll('~0', '~'))
    ctx.addIssue({ code: 'custom', path, message: error.expected })
    return z.NEVER
  }
}, shape)
