import { z } from 'zod'
import { id } from './core.ts'

const maxCells = 1 << 24
const dimension = z.int().min(1).max(maxCells)
const format = z.enum(['f32', 'i32', 'u32'])
const size = z
  .union([z.tuple([dimension, dimension]), z.tuple([dimension, dimension, dimension])])
  .refine(([x, y, d = 1]) => x * y * d <= maxCells, 'Expected at most 16,777,216 grid cells')
const resource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('buffer'), format, length: dimension }),
  z.strictObject({ kind: z.literal('grid'), format, size }),
])
const name = id
  .refine(key => key !== 'particles', 'The emitter owns particles.')
  .meta({ not: { const: 'particles' } })
const resources = z
  .record(name, resource)
  .refine(items => Object.keys(items).length <= 64, 'Expected at most 64 stage resources')
  .meta({ maxProperties: 64 })
const list = (min: number) =>
  z
    .array(id)
    .min(min)
    .max(8)
    .refine(items => new Set(items).size === items.length, 'Expected distinct resource names')
    .meta({ uniqueItems: true })
const stage = z.strictObject({
  id,
  kernel: id.describe('Name of a trusted kernel registered by the host.'),
  iterate: id.describe('The live particles or a declared input or output resource.'),
  reads: list(0).exactOptional(),
  writes: list(1),
  clear: list(0)
    .exactOptional()
    .describe('Named outputs to zero once before the first iteration in each update.'),
  iterations: z.int().min(1).max(64).exactOptional(),
})

export const simulationStages = z
  .strictObject({ resources, sequence: z.array(stage).min(1).max(64) })
  .superRefine(({ resources, sequence }, ctx) => {
    const ids = new Set<string>(),
      produced = new Set<string>(),
      paired = new Set<string>()
    const registrations = new Map<string, string>()
    function domain(key: string) {
      const r = Object.hasOwn(resources, key) ? resources[key] : undefined
      return !r ? key : r.kind === 'buffer' ? 'buffer' : r.size.length === 2 ? 'grid2d' : 'grid3d'
    }
    const port = (key: string) =>
      Object.hasOwn(resources, key) ? domain(key) + ':' + resources[key].format : key
    let dispatches = 0,
      bytes = 0
    for (const [
      i,
      { id, kernel, iterate, reads = [], writes, clear = [], iterations = 1 },
    ] of sequence.entries()) {
      function issue(message: string, ...path: (string | number)[]) {
        ctx.addIssue({ code: 'custom', path: ['sequence', i, ...path], message })
      }
      if (ids.has(id)) issue('Duplicate stage id', 'id')
      ids.add(id)
      const contract = JSON.stringify([domain(iterate), reads.map(port), writes.map(port)])
      if (registrations.has(kernel) && registrations.get(kernel) !== contract)
        issue('Kernel port types conflict with earlier use', 'kernel')
      registrations.set(kernel, contract)
      dispatches += iterations
      if (dispatches > 256) issue('Expected at most 256 total dispatches', 'iterations')
      if (!writes.includes(iterate) && !reads.includes(iterate))
        issue('Iteration domain must be read or written', 'iterate')
      if (iterate === 'particles' && !reads.includes('particles'))
        issue('Particle iteration requires a particle read', 'reads')
      if (writes.includes('particles') && iterate !== 'particles')
        issue('Particles can only write their own row', 'writes', writes.indexOf('particles'))
      const bindings =
        1 +
        reads.length +
        writes.length +
        Number(reads.includes('particles')) -
        Number(writes.includes('particles'))
      if (bindings > 8) issue('Expected at most eight storage bindings including counters')
      for (const [mode, items] of [
        ['reads', reads],
        ['writes', writes],
      ] as const) {
        for (const [j, key] of items.entries()) {
          if (key === 'particles') continue
          if (!Object.hasOwn(resources, key)) issue('Undeclared stage resource', mode, j)
          if (mode === 'reads') {
            if (writes.includes(key)) paired.add(key)
            else if (!produced.has(key)) issue('Read before first write', mode, j)
          } else produced.add(key)
        }
      }
      for (const [j, key] of clear.entries()) {
        if (key === 'particles' || !writes.includes(key))
          issue('Only named stage outputs can be cleared', 'clear', j)
      }
    }
    for (const [key, value] of Object.entries(resources)) {
      const path = ['resources', key]
      if (!produced.has(key))
        ctx.addIssue({ code: 'custom', path, message: 'Stage resource has no producer' })
      const cells =
        value.kind === 'buffer' ? value.length : value.size[0] * value.size[1] * (value.size[2] ?? 1)
      bytes += cells * (paired.has(key) ? 8 : 4)
      if (bytes > 256 * 1024 ** 2)
        ctx.addIssue({
          code: 'custom',
          path,
          message: 'Stage buffers exceed 256 MiB including ping-pong storage',
        })
    }
  })

export type SimulationStages = z.infer<typeof simulationStages>
