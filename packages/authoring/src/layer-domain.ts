import { z } from 'zod'
import { materialDomains } from './ports.ts'

/** The pure composition inspector checks model, graph edges, offset type and
 * host geometry before schema parsing. Keep the property descriptions here. */
export function domainFields<T extends z.ZodType>(value: T) {
  return {
    domain: z
      .enum(materialDomains)
      .exactOptional()
      .describe(
        'Material domain. Choose a surface, a full-screen image, screen distortion or a projected decal. Defaults to surface.',
      ),
    offset: value
      .exactOptional()
      .describe(
        '2D offset for distortion materials only. Use normalized screen UVs with the origin at the top left.',
      ),
  }
}
