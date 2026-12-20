import type {
  MaterialDomain,
  MaterialOutput,
  MaterialPort,
  MaterialProgramSpec,
  MaterialSemantic,
  MaterialStream,
} from './ports.ts'

/** The built-in streams may be narrowed for a particular mesh or host.
 * Scene inputs must be advertised explicitly by a renderer. */
export interface MaterialTarget {
  readonly output: MaterialOutput
  /** Ordinary particle draws accept surfaces and distortion. A dedicated
   * screen/decal host selects its own receiver domain explicitly. */
  readonly domain?: MaterialDomain
  readonly attributes?: readonly string[]
  /** Concrete mesh attribute widths. Omit for structural checks before assets are loaded. */
  readonly streams?: Readonly<Record<string, MaterialStream['type']>>
  /** Active, host-supplied per-instance ports. Constants consume no instance slots. */
  readonly inputs?: Readonly<Record<string, MaterialPort['type']>>
  /** Additional animated scalar channels supplied by the vertex shader (e.g. curves). */
  readonly varyingComponents?: number
  /** Locations explicitly requested with context.varyings in the vertex program. */
  readonly customVaryings?: number
  /** Optional vertex count for the extra interleaved mesh buffer. */
  readonly vertices?: number
  /** CPU and compute routes store evaluated opacity and size in one extra attribute. */
  readonly scaleAttribute?: boolean
  /** A resident draw fetches particle state, order and material inputs from
   * storage buffers. Only mesh geometry consumes vertex buffer locations. */
  readonly resident?: boolean
  readonly limits?: {
    readonly maxVertexAttributes?: number
    readonly maxVertexBuffers?: number
    readonly maxVertexBufferArrayStride?: number
    readonly maxInterStageShaderVariables?: number
    readonly maxBufferSize?: number
  }
  readonly semantics?: readonly MaterialSemantic[]
  readonly sceneColor?: boolean
  readonly sceneDepth?: boolean
}
export interface MaterialDiagnostic {
  readonly code:
    | 'output'
    | 'semantic'
    | 'attribute'
    | 'stream'
    | 'input'
    | 'limit'
    | 'sceneColor'
    | 'sceneDepth'
    | 'domain'
  /** Relative to the material program description. */
  readonly pointer: string
  readonly message: string
}
export interface MaterialCompatibility {
  readonly ok: boolean
  readonly diagnostics: readonly MaterialDiagnostic[]
}

const uvFor: Record<MaterialOutput, MaterialSemantic> = {
  sprite: 'spriteUV',
  stretched: 'spriteUV',
  mesh: 'meshUV',
  trail: 'stripUV',
  ribbon: 'stripUV',
}
const shared: readonly MaterialSemantic[] = [
  'screenUV',
  'worldPosition',
  'worldNormal',
  'viewDirection',
  'eyeDepth',
  'tint',
]
const builtins = ['position', 'normal', 'uv']
const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 } as const
export { streamIssues } from './stream-check.ts'

/** Additional resources beyond the existing position, normal and UV streams.
 * All extra mesh attributes share one tightly interleaved vertex buffer. */
export function materialStreamUsage(spec?: MaterialProgramSpec) {
  let attributes = 0,
    stride = 0,
    varyings = 0
  for (const { attribute, type, stage } of spec?.requirements.streams ?? []) {
    if (!builtins.includes(attribute)) {
      attributes++
      stride += 4 * widths[type]
    }
    if (stage !== 'vertex') varyings++
  }
  return { attributes, buffers: Number(attributes !== 0), stride, varyings }
}

function checkLimits(
  spec: MaterialProgramSpec,
  target: MaterialTarget,
  diagnostics: MaterialDiagnostic[],
  prefix: string,
) {
  let components = 0,
    fragment = target.varyingComponents ?? 0
  for (const key of ['varyingComponents', 'customVaryings', 'vertices'] as const) {
    const value = target[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
      diagnostics.push({
        code: 'limit',
        pointer: '/requirements',
        message: prefix + 'requires a nonnegative integer for ' + key,
      })
  }
  for (const [name, type] of Object.entries(target.inputs ?? {})) {
    const p = Object.hasOwn(spec.parameters, name) ? spec.parameters[name] : undefined
    if (!p?.animatable || p.type !== type) {
      diagnostics.push({
        code: 'input',
        pointer: '/ports',
        message: prefix + 'cannot bind ' + type + ' to ' + name,
      })
      continue
    }
    const width = type === 'vec4' ? 4 : type === 'vec3' || type === 'color' ? 3 : 1
    components += width
    if (p.stage !== 'vertex') fragment += width
  }
  if (components > 20)
    diagnostics.push({
      code: 'limit',
      pointer: '/ports',
      message: prefix + 'requires ' + components + ' dynamic scalar components, maximum 20',
    })
  const strip = target.output === 'trail'
  if (!target.limits || target.output === 'ribbon' || (strip && !target.resident)) return
  const mesh = materialStreamUsage(spec),
    scale = Number(target.scaleAttribute === true)
  const resident = target.resident === true
  const uv = target.streams?.uv ?? spec.requirements.streams?.find(s => s.attribute === 'uv')?.type
  const baseStride = uv === 'vec4' ? 16 : 12
  // Authored graph metadata enables preflight. The post-build count also
  // covers custom factories. Both counts refer to the same interpolators.
  const interpolators = Math.max(spec.requirements.customVaryings ?? 0, target.customVaryings ?? 0)
  const required = {
    maxVertexAttributes: strip ? 1 : mesh.attributes + (resident ? 3 : 9 + scale + Math.ceil(components / 4)),
    maxVertexBuffers: strip ? 1 : mesh.buffers + (resident ? 3 : 4 + scale + Number(components > 0)),
    maxVertexBufferArrayStride: strip ? 12 : Math.max(resident ? baseStride : 96, mesh.stride),
    maxInterStageShaderVariables: 6 + mesh.varyings + Math.ceil(fragment / 4) + interpolators,
    maxBufferSize: mesh.stride * (target.vertices ?? 0),
  }
  for (const key of Object.keys(required) as (keyof typeof required)[]) {
    const value = target.limits[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < required[key]))
      diagnostics.push({
        code: 'limit',
        pointer:
          key === 'maxInterStageShaderVariables' && spec.requirements.customVaryings
            ? '/requirements/customVaryings'
            : spec.requirements.streams
              ? '/requirements/streams'
              : '/ports',
        message: prefix + 'requires ' + key + ' >= ' + required[key] + ', available ' + value,
      })
  }
}

/** Structural checks are also used by offline linkers before a scene exists.
 * Strips generate their normal in the shader. Only meshes derive the world
 * normal from the supplied vertex buffer. */
export function outputDiagnostics(spec: MaterialProgramSpec, target: MaterialTarget): MaterialDiagnostic[] {
  const { output, attributes, semantics } = target
  const r = spec.requirements,
    uv = uvFor[output]
  const projected = target.domain === 'screen' || target.domain === 'decal'
  const streams = uv === 'stripUV' ? ['position', 'uv'] : builtins
  const typed = r.streams ?? []
  const diagnostics: MaterialDiagnostic[] = []
  const prefix = spec.id + ' on ' + output + ' '
  if (
    spec.domain &&
    (target.domain === undefined
      ? spec.domain === 'screen' || spec.domain === 'decal'
      : spec.domain !== target.domain)
  ) {
    diagnostics.push({
      code: 'domain',
      pointer: '/domain',
      message: prefix + 'requires the ' + spec.domain + ' material domain',
    })
  }
  if (!r.outputs.includes(output))
    diagnostics.push({
      code: 'output',
      pointer: '/requirements/outputs',
      message: prefix + 'is unsupported. Allowed outputs are ' + r.outputs.join(', '),
    })
  for (const [i, name] of r.semantics.entries()) {
    const pointer = '/requirements/semantics/' + i
    if ((name !== uv && !shared.includes(name)) || (semantics && !semantics.includes(name))) {
      diagnostics.push({
        code: 'semantic',
        pointer,
        message: prefix + 'requires unavailable semantic ' + name,
      })
      continue
    }
    const source = projected
      ? undefined
      : name === uv
        ? 'uv'
        : name === 'worldNormal' && output === 'mesh'
          ? 'normal'
          : undefined
    if (source && attributes && !attributes.includes(source) && !r.attributes.includes(source))
      diagnostics.push({
        code: 'attribute',
        pointer,
        message: prefix + 'requires geometry attribute ' + source + ' for ' + name,
      })
  }
  for (const [i, name] of r.attributes.entries()) {
    if (
      (!streams.includes(name) && !(output === 'mesh' && typed.some(s => s.attribute === name))) ||
      (attributes && !attributes.includes(name))
    )
      diagnostics.push({
        code: 'attribute',
        pointer: '/requirements/attributes/' + i,
        message: prefix + 'is missing geometry attribute ' + name,
      })
  }
  for (const [i, { attribute: name, type }] of typed.entries()) {
    const pointer = '/requirements/streams/' + i
    const concrete = target.streams
    if (
      output !== 'mesh' ||
      (attributes && !attributes.includes(name)) ||
      (concrete && !Object.hasOwn(concrete, name))
    )
      diagnostics.push({
        code: 'stream',
        pointer: pointer + '/attribute',
        message: prefix + 'requires mesh stream ' + name,
      })
    else if (concrete && concrete[name] !== type)
      diagnostics.push({
        code: 'stream',
        pointer: pointer + '/type',
        message: prefix + 'requires ' + name + ' as ' + type + ', received ' + concrete[name],
      })
  }
  checkLimits(spec, target, diagnostics, prefix)
  return diagnostics
}

/** Compare a validated description with a concrete output without running its
 * factory or allocating any renderer resources. Report every mismatch. */
export function materialCompatibility(
  spec: MaterialProgramSpec,
  target: MaterialTarget,
): MaterialCompatibility {
  const diagnostics = outputDiagnostics(spec, target)
  for (const key of ['sceneColor', 'sceneDepth'] as const) {
    if (spec.requirements[key] && target[key] !== true)
      diagnostics.push({
        code: key,
        pointer: '/requirements/' + key,
        message: spec.id + ' on ' + target.output + ' requires a ' + key + ' sampler',
      })
  }
  return { ok: diagnostics.length === 0, diagnostics }
}
