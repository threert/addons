import { z } from 'zod'

// Check interoperability in memory without shipping a parallel schema catalog.
export const project = schema => z.toJSONSchema(schema, { io: 'input', reused: 'ref' })
