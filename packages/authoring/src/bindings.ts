import { z } from 'zod'
import { id, curveIn, parameter } from './core.ts'
import { portRange } from './constraints.ts'
import { drawInputs } from './data.ts'
import {
  materialDomains,
  type MaterialDomain,
  materialOutputs,
  materialProgramSchema,
  type MaterialOutput,
  type MaterialPort,
} from './ports.ts'
import { outputDiagnostics } from './compatibility.ts'
export {
  materialCompatibility,
  materialStreamUsage,
  type MaterialTarget,
  type MaterialCompatibility,
  type MaterialDiagnostic,
} from './compatibility.ts'

export interface BindingOptions {
  /** Restrict parameters to compatible names. Omit when the play interface is unknown. */
  params?: Readonly<Record<string, z.input<typeof parameter>>>
  /** Screen and decal hosts accept constants, with no play or particle context. */
  domain?: MaterialDomain
  /** Resident views use a device-only expression grammar. */
  output?: MaterialOutput | 'pool'
  /** Matches MaterialVariantUse. A standalone pool draws a sprite by default. */
  poolGeometry?: 'sprite' | 'stretched' | 'mesh' | 'trail'
}
const optionsSchema = z
  .strictObject({
    domain: z.enum(materialDomains).optional(),
    output: z.enum([...materialOutputs, 'pool']).optional(),
    params: z.record(id, parameter).optional(),
    poolGeometry: z.enum(['sprite', 'stretched', 'mesh', 'trail']).optional(),
  })
  .refine(x => x.poolGeometry === undefined || x.output === 'pool', {
    path: ['poolGeometry'],
    message: 'Choose output pool to specify its geometry',
  })
const strip = (kind: BindingOptions['output']) => kind === 'trail' || kind === 'ribbon'
const phase = z.strictObject({ particle: z.literal('phase') })
const standard = drawInputs('particle'),
  resident = drawInputs('pool')
function expression(vector: boolean, pool: boolean) {
  const gram = pool ? resident : standard
  const schema: z.ZodType = vector ? gram.vec3 : gram.float
  const names = vector
    ? ['normal', 'position', 'tint', 'velocity']
    : ['age', 'time', 'gain', 'lifetime', 'index']
  const forbidden = vector ? ['component', 'length', 'dot'] : ['normalize', 'vec3']
  return schema
    .refine(
      x => x !== null && typeof x === 'object' && !Array.isArray(x),
      'Expected a computed ' + (vector ? 'vector' : 'scalar') + ' read at draw time',
    )
    .meta({
      type: 'object',
      properties: { particle: { enum: names } },
      not: {
        type: 'object',
        anyOf: forbidden.map(key => ({ type: 'object', required: [key], properties: { [key]: true } })),
      },
    })
}
const particleReads = [expression(false, false), expression(true, false)]
const poolReads = [expression(false, true), expression(true, true)]

function compatible(p: MaterialPort, q: z.input<typeof parameter>) {
  if (q.type === 'color') return (p.type === 'color' || p.type === 'vec3') && p.unit === q.space
  const [min, max] = portRange(p)
  return p.type === q.type && p.unit === q.unit && q.range[0] >= min && q.range[1] <= max
}
function input(p: MaterialPort, opts: BindingOptions) {
  const [min, max] = portRange(p)
  const component = z.number().min(min).max(max)
  const alternatives: z.ZodType[] = []
  const description = [p.description, p.type, p.unit, p.stage, p.mode, 'default ' + JSON.stringify(p.default)]
    .filter(Boolean)
    .join(' · ')
  if (opts.domain === 'screen' || opts.domain === 'decal') {
    const schema =
      p.type === 'float'
        ? component
        : p.type === 'vec4'
          ? z.tuple([component, component, component, component])
          : z.tuple([component, component, component])
    return schema.describe(description).exactOptional()
  }
  function parameter(port: MaterialPort) {
    const { params } = opts
    if (!params) return z.strictObject({ param: id })
    const allowed = Object.keys(params).filter(k => compatible(port, params[k]))
    if (allowed.length) return z.strictObject({ param: z.enum(allowed) })
  }
  if (p.type === 'float') {
    alternatives.push(component)
    const curve = curveIn(min, max)
    alternatives.push(
      strip(opts.output)
        ? z.strictObject({ curve })
        : z.strictObject({ curve, sample: z.enum(['current', 'stepStart']).exactOptional() }),
    )
    if (p.unit === 'ratio' && min <= 0 && max >= 1) alternatives.push(phase)
  } else if (p.type === 'vec4') {
    alternatives.push(z.tuple([component, component, component, component]))
    if (!strip(opts.output)) {
      const read = (opts.output === 'pool' ? poolReads : particleReads)[0]
      const param = parameter({ ...p, type: 'float' })
      const lane = param ? z.union([component, read, param]) : z.union([component, read])
      alternatives.push(z.strictObject({ components: z.tuple([lane, lane, lane, lane]) }))
    }
  } else alternatives.push(z.tuple([component, component, component]))
  if (p.type !== 'vec4') {
    const param = parameter(p)
    if (param) alternatives.push(param)
    if (!strip(opts.output))
      alternatives.push((opts.output === 'pool' ? poolReads : particleReads)[p.type === 'float' ? 0 : 1])
  }
  return z.union(alternatives).describe(description).exactOptional()
}

/** Give a tool just the writable inputs of the selected material variant.
 * Names, ranges and param choices come from the same spec used for rendering.
 * Linking checks nested expressions against their emitter and device. */
export function bindingsFor(source: unknown, options: BindingOptions = {}) {
  const spec = materialProgramSchema.parse(source)
  const parsed = optionsSchema.parse(options)
  // Without a selected output, expose particle reads only if some matching
  // emitter can actually use the material. A strip-only program stays narrow.
  const requested = parsed.output === 'pool' ? (parsed.poolGeometry ?? 'sprite') : parsed.output
  const { domain } = parsed
  if (domain === 'screen' || domain === 'decal') {
    const key = parsed.params
      ? 'params'
      : parsed.output !== undefined && parsed.output !== 'mesh'
        ? 'output'
        : undefined
    if (key)
      throw new z.ZodError([
        { code: 'custom', path: [key], message: 'Projected domains use a host mesh without play parameters' },
      ])
  }
  const candidates = requested ? [requested] : spec.requirements.outputs
  const matches = candidates.filter(output => !outputDiagnostics(spec, { output, domain }).length)
  if (!matches.length) {
    const issues = outputDiagnostics(spec, { output: candidates[0], domain })
    throw new z.ZodError(
      issues.map(({ message, code }) => ({
        code: 'custom',
        path: [code === 'domain' ? 'domain' : 'output'],
        message,
      })),
    )
  }
  const output =
    parsed.poolGeometry === 'trail'
      ? 'trail'
      : (parsed.output ?? matches.find(kind => !strip(kind)) ?? matches[0])
  const shape: Record<string, ReturnType<typeof input>> = Object.create(null)
  for (const name of spec.ports)
    shape[name] = input(spec.parameters[name], { output, domain, params: parsed.params })
  return z.strictObject(shape).describe(spec.family + ' / ' + spec.id)
}
