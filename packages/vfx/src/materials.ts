import { domainIssues } from './stream-check.generated.ts'
import {
  materialDomains,
  materialOutputs,
  materialSemantics,
  type MaterialOutput,
} from './material-contract.generated.ts'
import { outputDiagnostics, streamIssues } from './compatibility.ts'
import { validateRenderState } from './render-state.ts'
import { check, child, EffectError, fail } from './error.ts'
import { freeze, id, record, snapshot } from './source.ts'
import { outputsOf, outputPath } from './renderers/index.ts'
import type { DataRead, MaterialDataBindings, MaterialDataRead } from './data/types.ts'
import type { EffectDefinition, MaterialPlan, MaterialPort, MaterialProgramSpec, Resources } from './types.ts'
import { validateCurve } from './profiles.ts'

const dict = <V>(): Record<string, V> => Object.create(null)
const maxFloat = 3.4028234663852886e38
const finite = (x: unknown): x is number => typeof x === 'number' && Math.abs(x) <= maxFloat
function name(value: unknown, path: string): asserts value is string {
  id(value, path)
  check(!Object.hasOwn(Object.prototype, value), path, 'reserved name')
}
function strings(value: unknown, path: string): asserts value is string[] {
  check(
    Array.isArray(value) &&
      new Set(value).size === value.length &&
      value.every(s => typeof s === 'string' && s),
    path,
    'expected distinct nonempty strings',
  )
}
function bounds(p: MaterialPort): [number, number] {
  return [p.min ?? (p.type === 'color' ? 0 : -maxFloat), p.max ?? (p.type === 'color' ? 1 : maxFloat)]
}
function literal(value: unknown, p: MaterialPort, path: string) {
  if (p.type === 'enum') {
    check(typeof value === 'string' && p.choices?.includes(value), path, 'expected an allowed variant')
    return
  }
  const [min, max] = bounds(p)
  function scalar(v: unknown, at: string) {
    check(
      finite(v) && v >= min && v <= max,
      at,
      'expected a finite ' + p.unit + ' value in [' + min + ', ' + max + ']',
    )
    if (p.type === 'integer') check(Number.isSafeInteger(v), at, 'expected an integer')
  }
  if (p.type === 'float' || p.type === 'integer') return scalar(value, path)
  const width = p.type === 'vec4' ? 4 : 3
  check(
    Array.isArray(value) && value.length === width,
    path,
    'expected ' + (width === 4 ? 'four' : 'three') + ' ' + p.unit + ' components',
  )
  value.forEach((v, i) => scalar(v, child(path, i)))
}

/** Normalize a borrowed description without freezing the caller's objects. */
export function snapshotSpec(input: unknown, path = '/material'): MaterialProgramSpec {
  record(input, path, [
    'id',
    'family',
    'variant',
    'domain',
    'dependencies',
    'parameters',
    'textures',
    'ports',
    'requirements',
    'render',
  ])
  let copy: unknown
  try {
    copy = snapshot(input)
  } catch (e) {
    if (e instanceof EffectError) fail(path + e.pointer, e.expected)
    throw e
  }
  const spec = copy as MaterialProgramSpec
  name(spec.id, path + '/id')
  if (spec.domain !== undefined)
    check(materialDomains.includes(spec.domain), path + '/domain', 'unknown material domain')
  if (spec.dependencies !== undefined) {
    const deps = spec.dependencies,
      base = path + '/dependencies'
    strings(deps, base)
    check(deps.length, base, 'expected a nonempty list of material assets')
    for (const [i, k] of deps.entries()) {
      name(k, child(base, i))
      if (i) check(deps[i - 1] < k, child(base, i), 'expected sorted material asset ids')
    }
  }
  for (const key of ['family', 'variant'] as const)
    check(typeof spec[key] === 'string' && spec[key], child(path, key), 'expected a nonempty string')
  validateRenderState(spec.render, path + '/render')
  record(spec.requirements, path + '/requirements', [
    'outputs',
    'semantics',
    'attributes',
    'streams',
    'sceneColor',
    'sceneDepth',
    'usesFragmentDerivatives',
    'lighting',
    'customVaryings',
    'sampling',
  ])
  const sampling = spec.requirements.sampling
  if (sampling !== undefined) {
    const at = path + '/requirements/sampling'
    const keys = ['vertex', 'fragment', 'sceneColor', 'sceneDepth'] as const
    record(sampling, at, keys)
    for (const key of keys)
      check(
        Number.isSafeInteger(sampling[key]) && sampling[key] >= 0,
        child(at, key),
        'expected a nonnegative texture read count',
      )
  }
  const { customVaryings } = spec.requirements
  if (customVaryings !== undefined)
    check(
      Number.isSafeInteger(customVaryings) && customVaryings > 0,
      path + '/requirements/customVaryings',
      'expected a positive number of interpolators',
    )
  for (const key of ['outputs', 'semantics'] as const) {
    const at = child(path + '/requirements', key),
      values = spec.requirements[key]
    const choices: readonly string[] = key === 'outputs' ? materialOutputs : materialSemantics
    strings(values, at)
    if (key === 'outputs') check(values.length, at, 'expected at least one material output')
    for (const [i, value] of values.entries())
      check(choices.includes(value), child(at, i), 'expected one of ' + choices.join(', '))
  }
  const lighting = spec.requirements.lighting
  check(
    lighting === undefined || ['lit', 'unlit', 'transmission'].includes(lighting),
    path + '/requirements/lighting',
    'unknown lighting model',
  )
  strings(spec.requirements.attributes, path + '/requirements/attributes')
  const streams = spec.requirements.streams
  if (streams !== undefined) {
    const at = path + '/requirements/streams'
    check(Array.isArray(streams) && streams.length, at, 'expected at least one mesh stream')
    for (const [i, s] of streams.entries()) {
      const p = child(at, i)
      record(s, p, ['attribute', 'type', 'stage'])
      name(s.attribute, p + '/attribute')
      check(
        typeof s.type === 'string' && ['float', 'vec2', 'vec3', 'vec4'].includes(s.type),
        p + '/type',
        'unknown mesh stream type',
      )
      check(
        typeof s.stage === 'string' && ['vertex', 'fragment', 'both'].includes(s.stage),
        p + '/stage',
        'unknown shader stage',
      )
    }
    const [issue] = streamIssues(streams)
    if (issue) fail(child(child(at, issue.index), issue.field), issue.message)
  }
  for (const key of ['sceneColor', 'sceneDepth', 'usesFragmentDerivatives'] as const) {
    const v = spec.requirements[key]
    check(v === undefined || typeof v === 'boolean', child(path + '/requirements', key), 'expected a boolean')
  }
  record(spec.parameters, path + '/parameters')
  if (spec.textures !== undefined) {
    const base = path + '/textures'
    record(spec.textures, base)
    const resources = new Map<string, string>()
    check(Object.keys(spec.textures).length > 0, base, 'expected at least one texture slot')
    for (const [key, slot] of Object.entries(spec.textures)) {
      const at = child(base, key)
      name(key, at)
      check(!Object.hasOwn(spec.parameters, key), at, 'texture and parameter names must differ')
      record(slot, at, ['type', 'colorSpace', 'resource', 'stage'])
      name(slot.resource, at + '/resource')
      check(slot.type === 'texture2d', at + '/type', 'expected texture2d')
      check(['vertex', 'fragment', 'both'].includes(slot.stage), at + '/stage', 'unknown texture stage')
      check(
        ['srgb', 'linear-srgb', 'none'].includes(slot.colorSpace),
        at + '/colorSpace',
        'unknown color space',
      )
      const previous = resources.get(slot.resource)
      check(
        previous === undefined || previous === slot.colorSpace,
        at + '/colorSpace',
        'conflicting color spaces for ' + slot.resource,
      )
      resources.set(slot.resource, slot.colorSpace)
    }
  }
  strings(spec.ports, path + '/ports')
  const dynamic = new Set(spec.ports)
  for (const [k, p] of Object.entries(spec.parameters)) {
    const at = child(path + '/parameters', k)
    name(k, at)
    record(p, at, [
      'type',
      'unit',
      'default',
      'min',
      'max',
      'animatable',
      'mode',
      'stage',
      'description',
      'choices',
    ])
    check(
      p.description === undefined || typeof p.description === 'string',
      at + '/description',
      'expected a string',
    )
    check(
      ['float', 'vec3', 'vec4', 'color', 'integer', 'enum'].includes(p.type),
      at + '/type',
      'unknown parameter type',
    )
    check(typeof p.unit === 'string' && p.unit.length, at + '/unit', 'expected an explicit unit')
    if (p.type === 'color') check(p.unit === 'linear-srgb', at + '/unit', 'expected linear-srgb')
    check(
      ['absolute', 'add', 'multiply'].includes(p.mode),
      at + '/mode',
      'expected absolute, add or multiply',
    )
    check(['vertex', 'fragment', 'both'].includes(p.stage), at + '/stage', 'unknown shader stage')
    check(typeof p.animatable === 'boolean', at + '/animatable', 'expected a boolean')
    if (p.type === 'enum' || p.choices !== undefined) strings(p.choices, at + '/choices')
    if (p.animatable)
      check(p.type !== 'integer' && p.type !== 'enum', at + '/type', 'variants are selected at creation')
    if (p.min !== undefined) check(finite(p.min), at + '/min', 'expected a finite minimum')
    if (p.max !== undefined) check(finite(p.max), at + '/max', 'expected a finite maximum')
    const [min, max] = bounds(p)
    check(min <= max, at + '/max', 'maximum is below minimum')
    literal(p.default, p, at + '/default')
    check(
      dynamic.delete(k) === p.animatable,
      at + '/animatable',
      'dynamic ports must match animatable inputs',
    )
  }
  check(dynamic.size === 0, path + '/ports', 'undeclared port ' + [...dynamic][0])
  const [issue] = domainIssues(spec)
  if (issue) fail(issue.path.reduce(child, path), issue.message)
  return freeze(spec)
}
/** Add descriptions to a CPU compiler or an asset checker without loading Three.js. */
export function withMaterialSpecs(resources: Resources, specs: readonly MaterialProgramSpec[]): Resources {
  check(Array.isArray(specs), '/programs', 'expected material descriptions')
  const materials = new Map(resources.materials)
  for (const [i, source] of specs.entries()) {
    const path = child('/programs', i),
      spec = snapshotSpec(source, path)
    check(!materials.has(spec.id), path + '/id', 'duplicate material ' + spec.id)
    materials.set(spec.id, spec)
  }
  return { ...resources, materials }
}

type BindingRow = MaterialPlan['bindings'][number]
type OutputBindings = Readonly<Record<string, import('./material-types.ts').MaterialBinding>>
/** Shared by timeline outputs, continuous beams and device pools. */
export function linkMaterialInputs(
  spec: MaterialProgramSpec,
  values: OutputBindings,
  params: EffectDefinition['params'],
  at: string,
  allowData = true,
) {
  const reads = dict<MaterialDataRead>()
  const parameters = new Set<string>()
  const bindings: Omit<BindingRow, 'material' | 'layer' | 'output'>[] = []
  const base = at + '/bindings'
  record(values, base)
  let components = 0
  for (const [input, v] of Object.entries(values)) {
    const path = child(base, input)
    check(Object.hasOwn(spec.parameters, input), path, 'undeclared input on ' + spec.family)
    const p = spec.parameters[input],
      { type, unit, stage } = p
    check(p.animatable, path, 'set this parameter on the material instance before compilation')
    const vector = type === 'vec3' || type === 'color'
    const [min, max] = bounds(p)
    function parameter(key: string, at: string, scalar: boolean) {
      name(key, at)
      const declared = params?.[key]
      check(declared && Object.hasOwn(params!, key), at, 'undeclared play parameter')
      if (declared.type !== 'color') {
        check(
          (scalar ? declared.type === 'float' : type === 'vec3' && declared.type === 'vec3') &&
            unit === declared.unit,
          at,
          'expected ' + (scalar ? 'float' : type) + ' in ' + unit,
        )
        check(
          declared.range[0] >= min && declared.range[1] <= max,
          at,
          'parameter range exceeds material input',
        )
      } else
        check(vector && declared.space === unit, at, 'expected ' + (scalar ? 'float' : type) + ' in ' + unit)
      parameters.add(key)
    }
    let source: BindingRow['source']
    if (typeof v === 'number' || Array.isArray(v)) {
      literal(v, p, path)
      source = 'constant'
    } else {
      record(v, path)
      if (type === 'vec4') {
        check(allowData, path, 'strip bindings require a vec4 literal')
        record(v, path, ['components'])
        const at = path + '/components'
        check(
          'components' in v && Array.isArray(v.components) && v.components.length === 4,
          at,
          'expected four scalar reads',
        )
        for (const [i, lane] of v.components.entries()) {
          const p = child(at, i)
          if (typeof lane === 'number') {
            check(
              finite(lane) && lane >= min && lane <= max,
              p,
              'expected a finite ' + unit + ' component in range',
            )
            continue
          }
          record(lane, p)
          if ('param' in lane) {
            record(lane, p, ['param'])
            parameter(lane.param, p + '/param', true)
          }
        }
        reads[input] = { type, components: v.components }
        source = 'data'
      } else if ('components' in v) {
        fail(path + '/components', 'packed scalar reads require a vec4 input')
      } else if ('curve' in v) {
        record(v, path, allowData ? ['curve', 'sample'] : ['curve'])
        if ('sample' in v)
          check(
            v.sample === 'current' || v.sample === 'stepStart',
            path + '/sample',
            'expected current or stepStart',
          )
        check(!vector, path, 'normalized curves require a scalar port')
        validateCurve(v.curve, path + '/curve', min, max)
        source = 'curve'
      } else if ('param' in v) {
        record(v, path, ['param'])
        parameter(v.param, path + '/param', type === 'float')
        source = 'param'
      } else if ('particle' in v && v.particle === 'phase') {
        record(v, path, ['particle'])
        check(
          type === 'float' && unit === 'ratio' && min <= 0 && max >= 1,
          path,
          'phase requires a ratio in [0, 1]',
        )
        source = 'phase'
      } else {
        check(allowData, path, 'strip bindings do not have per-particle data')
        source = 'data'
        reads[input] = { type: vector ? 'vec3' : 'float', read: v as DataRead }
      }
    }
    if (source === 'data' || source === 'param') components += type === 'vec4' ? 4 : vector ? 3 : 1
    check(components <= 20, path, 'at most 20 dynamic scalar components per output')
    bindings.push({ input, source, type, unit, stage })
  }
  return { reads, bindings, parameters }
}

/** Keep direct device expressions out of the CPU attribute program. A
 * request for a field, attribute or general expression uses the very same
 * data compiler as regular output attributes. */
export function compileMaterials(
  d: EffectDefinition,
  resources: Resources,
): { plan?: MaterialPlan; data?: MaterialDataBindings } {
  const specs = dict<MaterialProgramSpec>(),
    parameters = new Set<string>(),
    bindings: BindingRow[] = []
  let data: Record<string, Record<string, Record<string, MaterialDataRead>>> | undefined
  function attach(
    layer: string,
    output: string,
    material: string,
    values: OutputBindings | undefined,
    at: string,
    kind: MaterialOutput,
  ) {
    const raw = resources.materials.get(material)
    check(raw, at + '/material', 'material ' + material + ' not found')
    const spec = (specs[material] ??= snapshotSpec(raw, at + '/material'))
    check(spec.id === material, at + '/material', 'resource id mismatch')
    const [problem] = outputDiagnostics(spec, { output: kind })
    if (problem) fail(at + '/material', problem.message)
    if (values === undefined) return
    const result = linkMaterialInputs(spec, values, d.params, at, kind !== 'trail' && kind !== 'ribbon')
    for (const name of result.parameters) parameters.add(name)
    for (const row of result.bindings) {
      bindings.push({ material, layer, output, ...row })
    }
    if (Object.keys(result.reads).length) {
      data ??= dict()
      const outputs = (data[layer] ??= dict())
      outputs[output] = result.reads
    }
  }
  for (const [layer, value] of Object.entries(d.layers ?? {})) {
    const path = child('/layers', layer) + '/settings'
    if (value.type === 'ribbon' && value.settings)
      attach(layer, 'main', value.settings.material, value.settings.bindings, path, 'ribbon')
    if (value.type !== 'emitter') continue
    for (const [output, o] of outputsOf(value.settings)) {
      const at = outputPath(path, output)
      attach(layer, output, o.material, o.bindings, at, o.shape.kind)
    }
  }
  return Object.keys(specs).length ? { plan: { specs, parameters: [...parameters], bindings }, data } : {}
}
