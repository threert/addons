import type { FunctionDescriptor } from '../functions/catalog.ts'
import type { MaterialPort } from '../material-contract.generated.ts'
import { copyJSON } from '../instance-source.ts'
import { plain } from '../parameters.ts'
import { assetTemplates, dependenciesFor, templatesFor, type Template, type Templates } from './assets.ts'
import {
  choice,
  coverage,
  expect,
  freeze,
  invalid,
  literal,
  lookup,
  names,
  object,
  used,
  valueTypes,
  type CompositionPorts,
} from './checks.ts'
import { compositionFunctions } from './expressions.ts'
import type { TextureSlots } from '../texture-slots.ts'
import { operation, type Stage } from './operators.ts'
import { checkPhysicalInput, physicalControl } from './physical.ts'
import { needsDerivatives, pruneExpressions, type ExpressionOrigins } from './prune.ts'
import { stagePlan } from './usage.ts'
import type { vertexDeclarations } from './vertex.ts'
import {
  compositionChannels,
  compositionInputs,
  fragmentInputs,
  vertexInputs,
  compositionLimits as limits,
  surfaceAttributes,
  unlitAttributes,
  iridescenceThicknessBounds,
  type CompositionAssets,
  type Instruction,
  type LayerInstruction,
  type Operand,
} from './types.ts'

export { checkTextureInput } from './physical.ts'

const selectors = ['param', 'input', 'node', 'arg', 'stream', 'varying'] as const
const referenceFields = [...selectors, 'channels']
type Args = Record<string, Operand>
type Surface = { fields: LayerInstruction['fields']; mask?: Operand }
type Outputs = { value: Operand } | Surface
type Namespace = { definitions: Templates; calls: Set<string> }
type Declarations = Pick<ReturnType<typeof vertexDeclarations>, 'streams' | 'varyings'>

// Only immutable snapshots are memoized. A mutable asset table is copied
// and validated on each inspection, preserving old programs across edits.
const registries = new WeakMap<object, Templates>()
export function validateCompositionAssets(raw: unknown): CompositionAssets {
  if (plain(raw) && registries.has(raw)) return raw as CompositionAssets
  const source = copyJSON(raw, '/assets')
  const assets = assetTemplates(source)
  for (const template of Object.values(assets)) {
    lowerGraph({}, {}, {}, assets, { streams: [], varyings: {} }).validate(template)
  }
  const table = freeze(source) as CompositionAssets
  registries.set(table, assets)
  return table
}
/** Do not clone a previously checked registry with the host's program
 * options. Preserve descriptors so the normal options checks still apply. */
export function splitGraphOptions<T extends object>(
  options: T,
): { settings: Omit<T, 'assets'>; assets?: CompositionAssets } {
  if (!plain(options) || !Object.hasOwn(options, 'assets')) return { settings: options }
  const { assets: slot, ...fields } = Object.getOwnPropertyDescriptors(options)
  if (!slot?.enumerable || !('value' in slot))
    invalid('/options/assets', 'accessor', 'data', 'Provide the asset table as an enumerable data property.')
  return {
    settings: Object.defineProperties({}, fields) as Omit<T, 'assets'>,
    assets: validateCompositionAssets(slot.value),
  }
}
export function checkedTemplates(source?: CompositionAssets): Templates {
  return source === undefined ? {} : registries.get(validateCompositionAssets(source))!
}

/** A value-only fragment graph. The caller owns surface semantics and may
 * keep a subset of outputs after the full graph has passed validation. */
export function lowerFragmentGraph(
  raw: Record<string, unknown>,
  parameters: CompositionPorts,
  textures: TextureSlots,
  assets?: CompositionAssets,
) {
  const origins: ExpressionOrigins = new WeakMap()
  const graph = lowerGraph(
    raw,
    parameters,
    textures,
    checkedTemplates(assets),
    { streams: [], varyings: {} },
    { fragmentOnly: true, origins },
  )
  return {
    instructions: graph.instructions,
    read(value: unknown, path: string) {
      return graph.read(value, path)
    },
    finish(extraTextures?: Iterable<string>) {
      const result = graph.finish(extraTextures)
      return {
        ...result,
        prune: (roots: readonly Operand[]) => pruneExpressions(result.instructions, origins, roots),
      }
    },
  }
}

export function swizzle(value: Operand, field: unknown, path: string): Operand {
  if (field === undefined) return value
  const raw = choice(field, compositionChannels, path)
  const width = valueTypes.indexOf(value.type) + 1
  const indices = [...raw].map(c => 'xyzwrgba'.indexOf(c) % 4)
  if (width < 2 || indices.some(i => i >= width))
    invalid(path, raw, value.type, 'The selected component is outside the vector.')
  const base = value.value
  if (Array.isArray(base)) {
    return literal(indices.length === 1 ? base[indices[0]] : indices.map(i => base[i]), path)
  }
  const source = value.channels ?? 'xyzw'
  const host = typeof base === 'object' && ('stream' in base || 'varying' in base || 'param' in base)
  return {
    type: valueTypes[indices.length - 1],
    value: base,
    channels: indices.map(i => source[i]).join(''),
    ...(host && { sourceType: value.sourceType ?? value.type }),
  }
}

/** Two instruction streams share the declaration table, never intermediate
 * indices. Each function invocation has a private cache and lexical namespace. */
export function lowerGraph(
  raw: Record<string, unknown>,
  parameters: CompositionPorts,
  textures: TextureSlots,
  assets: Templates,
  declarations: Declarations,
  { fragmentOnly, origins }: { fragmentOnly?: boolean; origins?: ExpressionOrigins } = {},
) {
  const functions = templatesFor(raw, assets)
  const outer: Namespace = { definitions: functions.definitions, calls: new Set() }
  const rootNodes = names(raw.nodes === undefined ? {} : raw.nodes, '/nodes', limits.nodes)
  const active = new Set<string>(),
    dependencies = new Set<string>(),
    rootUsed = new Set<string>()
  const ports = new Map<string, MaterialPort['stage']>()
  const samples = new Set<string>(),
    varyings = new Set<string>()
  const inputs = {
    vertex: new Set<keyof typeof compositionInputs>(),
    fragment: new Set<keyof typeof compositionInputs>(),
  }
  const streams = { vertex: new Set<string>(), fragment: new Set<string>() }
  const streamTypes = Object.fromEntries(declarations.streams.map(s => [s.attribute, s]))
  const scene = new Set<'color' | 'depth'>()
  const lists: Record<Stage, Instruction[]> = { vertex: [], fragment: [] }
  let expansions = 0
  function emit(stage: Stage, instruction: Instruction, type: Operand['type'], path: string): Operand {
    const count = lists.vertex.length + lists.fragment.length + 1
    if (count > limits.instructions)
      invalid(path, count, limits.instructions, 'The expanded graph exceeds the instruction limit.')
    return { value: { index: lists[stage].push(instruction) - 1 }, type }
  }
  function saturate(value: Operand, at: string, stage: Stage = 'fragment') {
    if (typeof value.value === 'number') return value
    return emit(stage, { op: 'saturate', a: value }, 'float', at)
  }
  function combine(a: Operand, b: Operand, at: string) {
    if (a.value === 0 || b.value === 0) return literal(0, at)
    return emit('fragment', { op: 'multiply', a: saturate(a, at), b: saturate(b, at) }, 'float', at)
  }

  function scope(stage: Stage, namespace: Namespace, template?: Template, args?: Args) {
    const prefix = template?.path ?? '',
      path = prefix + '/nodes'
    const nodes = template?.nodes ?? rootNodes
    const visiting = new Set<string>(),
      values = new Map<string, Operand>(),
      readArgs = new Set<string>()
    function fragment(at: string, key: unknown) {
      if (stage === 'vertex')
        invalid(at, key, 'fragment', 'This input or operation is only available in the fragment stage.')
    }
    function read(value: unknown, at: string): Operand {
      if (typeof value === 'number' || Array.isArray(value)) return literal(value, at)
      const ref = object(value, at, referenceFields)
      const key = choice(
        Object.keys(ref).find(k => k !== 'channels'),
        selectors,
        at,
      )
      object(ref, at, [key, 'channels'])
      let op: Operand
      const where = at + '/' + key
      if (key === 'node') {
        const name = lookup(nodes, ref.node, where)
        if (visiting.has(name)) invalid(where, name, 'acyclic', 'The graph contains a cycle.')
        op = values.get(name) ?? build(name)
      } else if (key === 'arg') {
        if (!args)
          return invalid(
            where,
            ref.arg,
            'argument',
            'Only functions and standalone assets can read arguments.',
          )
        const name = lookup(args, ref.arg, where)
        readArgs.add(name)
        op = args[name]
      } else {
        if (args) return invalid(where, ref[key], 'arg', 'Pass host values as arguments.')
        if (fragmentOnly && (key === 'stream' || key === 'varying')) {
          invalid(
            where,
            key,
            ['input', 'param', 'node'],
            'This material does not support custom vertex attributes or varyings.',
          )
        }
        if (key === 'input') {
          const input = fragmentOnly
            ? lookup(fragmentInputs, ref.input, where)
            : lookup(compositionInputs, ref.input, where)
          if (!Object.hasOwn(vertexInputs, input)) fragment(where, input)
          inputs[stage].add(input)
          op = { type: compositionInputs[input], value: { input } }
        } else if (key === 'stream') {
          const stream = lookup(streamTypes, ref.stream, where)
          const { type, stage: allowed } = streamTypes[stream]
          if (allowed !== stage && allowed !== 'both')
            invalid(where, stream, stage, 'The vertex attribute is unavailable in this shader stage.')
          streams[stage].add(stream)
          op = { type, value: { stream } }
        } else if (key === 'varying') {
          fragment(where, ref.varying)
          const varying = lookup(declarations.varyings, ref.varying, where)
          varyings.add(varying)
          op = { type: declarations.varyings[varying], value: { varying } }
        } else {
          const param = lookup(parameters, ref.param, where),
            type = parameters[param].type
          ports.set(param, ports.has(param) && ports.get(param) !== stage ? 'both' : stage)
          op = { type: type === 'color' ? 'vec3' : type, value: { param } }
        }
      }
      const result = swizzle(op, ref.channels, at + '/channels')
      const inherited = origins?.get(op)
      if (result !== op && inherited) origins?.set(result, inherited)
      return result
    }
    function call(node: Record<string, unknown>, at: string, layer: boolean): Outputs {
      object(node, at, ['call', 'inputs'])
      const name = lookup(namespace.definitions, node.call, at + '/call')
      const target = namespace.definitions[name]
      if (active.has(target.path))
        invalid(
          at + '/call',
          name,
          'acyclic',
          'Functions and assets cannot reference each other recursively.',
        )
      if (layer !== (target.kind === 'layer')) {
        invalid(
          at + '/call',
          target.kind,
          layer ? 'layer' : ['function', 'mask'],
          'The output type of this call does not match the expected type.',
        )
      }
      const provided = object(node.inputs, at + '/inputs', Object.keys(target.inputs))
      const supplied: Args = {}
      for (const [key, type] of Object.entries(target.inputs)) {
        const slot = at + '/inputs/' + key
        supplied[key] = expect(read(provided[key], slot), slot, type)
      }
      namespace.calls.add(name)
      const result = invoke(target, stage, supplied)
      if (!origins || !target.asset || !('value' in result)) return result
      const value = { ...result.value }
      origins.set(value, [...(origins.get(result.value) ?? []), target.asset])
      return { value }
    }
    function surface(value: unknown, at: string): Surface {
      const definition = object(value, at)
      if ('call' in definition) return call(definition, at, true) as Surface
      const fields = raw.model === 'unlit' ? unlitAttributes : Object.keys(surfaceAttributes)
      object(value, at, fields)
      if (!Object.keys(definition).length)
        invalid(at, definition, fields, 'A surface needs at least one attribute.')
      const attributes: Args = {}
      for (const field of fields)
        if (Object.hasOwn(definition, field)) {
          const slot = at + '/' + field
          const type = surfaceAttributes[field as keyof typeof surfaceAttributes]
          const control = physicalControl(field)
          const bounds =
            control ??
            (field === 'iridescenceThickness'
              ? iridescenceThicknessBounds
              : type === 'float' || field === 'sheenColor'
                ? coverage
                : undefined)
          const input = expect(read(definition[field], slot), slot, type, bounds)
          if (control) checkPhysicalInput(control, input, slot, parameters, lists[stage], textures)
          attributes[field] = input
        }
      return { fields: attributes }
    }
    function build(name: string): Operand {
      const at = path + '/' + name
      if (++expansions > limits.instructions)
        invalid(at, expansions, limits.instructions, 'Function expansion exceeds the node limit.')
      visiting.add(name)
      const result = compile(object(nodes[name], at), at)
      values.set(name, result)
      if (!template) rootUsed.add(name)
      visiting.delete(name)
      return result
    }
    function compile(node: Record<string, unknown>, at: string): Operand {
      if ('sample' in node || 'scene' in node) {
        const key = 'sample' in node ? 'sample' : 'scene'
        if (fragmentOnly && key === 'scene')
          invalid(at + '/scene', node.scene, 'sample', 'This material does not support scene sampling.')
        object(node, at, key === 'sample' ? [key, 'uv', 'level'] : [key, 'uv'])
        if (args) invalid(at + '/' + key, node[key], 'arg', 'Pass the sampled value as an argument.')
        if (key === 'scene') {
          fragment(at + '/' + key, node[key])
          const target = choice(node.scene, ['color', 'depth'] as const, at + '/scene')
          if (node.uv === undefined && target === 'depth') {
            return read({ input: 'sceneDepth' }, at)
          }
          const coords = node.uv === undefined ? { input: 'screenUV' } : node.uv
          const uv = expect(read(coords, at + '/uv'), at + '/uv', 'vec2')
          scene.add(target)
          return emit(stage, { scene: target, uv }, target === 'color' ? 'vec4' : 'float', at)
        }
        const uv = expect(read(node.uv, at + '/uv'), at + '/uv', 'vec2')
        const sample = lookup(textures, node.sample, at + '/sample')
        const slot = textures[sample]
        if (stage === 'vertex' && node.level === undefined) {
          invalid(
            at + (slot.stage === 'fragment' ? '/sample' : '/level'),
            sample,
            'explicit level',
            'For vertex sampling, set the texture stage to vertex or both and specify a nonnegative mip level.',
          )
        }
        if (slot.stage !== stage && slot.stage !== 'both') {
          invalid(
            '/textures/' + sample + '/stage',
            slot.stage,
            [stage, 'both'],
            'The texture is sampled in the ' + stage + ' stage.',
          )
        }
        samples.add(sample)
        if (node.level === undefined) {
          return emit(stage, { sample, uv }, 'vec4', at)
        }
        const level = expect(read(node.level, at + '/level'), at + '/level', 'float', { min: 0 })
        return emit(stage, { sample, uv, level }, 'vec4', at)
      }
      if ('op' in node) {
        return operation(node, at, stage, read, (instruction, type) => emit(stage, instruction, type, at))
      }
      if ('call' in node) return (call(node, at, false) as { value: Operand }).value
      object(node, at, ['fn', 'inputs', 'parameters'])
      const fn = lookup(compositionFunctions, node.fn, at + '/fn')
      const def: FunctionDescriptor = compositionFunctions[fn]
      if (!def.stages.includes(stage))
        invalid(at + '/fn', fn, stage, 'This function does not support the selected shader stage.')
      const provided = object(
        node.inputs,
        at + '/inputs',
        def.inputs.map(slot => slot.name),
      )
      const operands = def.inputs.map(({ name, type }) => {
        const slot = at + '/inputs/' + name
        return expect(read(provided[name], slot), slot, type)
      })
      const options = object(
        node.parameters === undefined ? {} : node.parameters,
        at + '/parameters',
        Object.keys(def.parameters),
      )
      const overrides: Args = {}
      for (const [key, constraint] of Object.entries(def.parameters))
        if (Object.hasOwn(options, key)) {
          const slot = at + '/parameters/' + key
          overrides[key] = expect(read(options[key], slot), slot, constraint.type, constraint)
        }
      if (def.automaticFootprint && !overrides.footprint) {
        fragment(at + '/parameters/footprint', fn)
      }
      return emit(stage, { fn, inputs: operands, parameters: overrides }, def.output.type, at)
    }
    return {
      read,
      surface,
      resolved: (name: string) => values.get(name),
      usage: () => stagePlan(stage, lists[stage], values, inputs[stage], streams[stage], ports),
      finish() {
        used(nodes, values, path)
        if (args) used(args, readArgs, prefix + '/inputs')
      },
    }
  }
  function invoke(template: Template, stage: Stage, args: Args): Outputs {
    const { path, asset, kind } = template
    if (asset) dependencies.add(asset)
    if (kind === 'layer' && ++expansions > limits.instructions)
      invalid(path, expansions, limits.instructions, 'Layer expansion exceeds the instruction limit.')
    const namespace = asset
      ? { definitions: dependenciesFor(template, assets), calls: new Set<string>() }
      : outer
    active.add(path)
    const child = scope(stage, namespace, template, args)
    const at = path + '/output'
    let result: Outputs
    if (kind === 'layer') {
      const layer = child.surface(template.output, at)
      if (template.mask === undefined) result = layer
      else {
        const slot = path + '/mask'
        const mask = expect(child.read(template.mask, slot), slot, 'float', coverage)
        result = { fields: layer.fields, mask: layer.mask ? combine(layer.mask, mask, slot) : mask }
      }
    } else {
      const value = child.read(template.output, at)
      result = { value: kind === 'mask' ? saturate(expect(value, at, 'float', coverage), at, stage) : value }
    }
    child.finish()
    if (asset) used(template.imports, namespace.calls, path + '/imports')
    active.delete(path)
    return result
  }

  const stages = { vertex: scope('vertex', outer), fragment: scope('fragment', outer) }
  return {
    instructions: lists.fragment as readonly Instruction[],
    usage: () => ({ vertex: stages.vertex.usage(), fragment: stages.fragment.usage() }),
    // Do not compile a new stage or mark an unreachable node used when inspecting a preview.
    resolved(name: string, stage: Stage) {
      return stages[stage].resolved(name)
    },
    read(value: unknown, path: string, stage: Stage = 'fragment') {
      return stages[stage].read(value, path)
    },
    surface: stages.fragment.surface,
    combine,
    validate(template: Template) {
      const args: Args = {}
      for (const [name, type] of Object.entries(template.inputs))
        args[name] = { type, value: { param: name } }
      invoke(template, 'fragment', args)
    },
    finish(extraTextures: Iterable<string> = []) {
      used(rootNodes, rootUsed, '/nodes')
      used(functions.local, outer.calls, '/functions')
      used(functions.imported, outer.calls, '/imports')
      used(parameters, ports, '/parameters')
      // Texture reads contributed by a host (e.g. tangent maps) belong to
      // this validation only. A rejected attempt cannot retain partial usage.
      const allSamples = new Set(samples)
      for (const name of extraTextures) allSamples.add(lookup(textures, name, '/textures'))
      used(textures, allSamples, '/textures')
      used(declarations.varyings, varyings, '/vertex/varyings')
      declarations.streams.forEach(({ attribute, stage }, i) => {
        if (!streams.vertex.has(attribute) && !streams.fragment.has(attribute))
          invalid(
            '/streams/' + i + '/attribute',
            attribute,
            'reachable',
            'This attribute is not connected to any output.',
          )
        if (raw.vertex === undefined && stage !== 'fragment') {
          invalid(
            '/streams/' + i + '/stage',
            stage,
            'fragment',
            'Declare a vertex output to use this vertex attribute.',
          )
        }
      })
      for (const [name, stage] of ports) parameters[name] = { ...parameters[name], stage }
      return {
        inputs: new Set([...inputs.vertex, ...inputs.fragment]),
        samples: allSamples,
        derivatives: lists.fragment.some(needsDerivatives),
        scene,
        dependencies: [...dependencies].sort(),
        instructions: lists.fragment,
        vertexInstructions: lists.vertex,
      }
    },
  }
}
