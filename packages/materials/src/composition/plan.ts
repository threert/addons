import { copyJSON } from '../instance-source.ts'
import {
  materialOutputs,
  materialRenderState,
  type MaterialProgramSpec,
  type MaterialSemantic,
} from '../material-contract.generated.ts'
import { requireAttributes } from '../parameters.ts'
import { readProgramOptions, resolveProgramRender, type MaterialProgramOptions } from '../program-spec.ts'
import { finalizeDomain, lowerDomain } from '../scene/domain.ts'
import { readTextureSlots } from '../texture-slots.ts'
import {
  choice,
  coverage,
  expect,
  freeze,
  id,
  invalid,
  lookup,
  names,
  object,
  readParameters,
  used,
} from './checks.ts'
import { checkedTemplates, lowerGraph, splitGraphOptions } from './graph.ts'
import { physicalFeature } from './physical.ts'
import {
  COMPOSITION_FORMAT,
  compositionLimits as limits,
  type CompositionPlan,
  type CompositionAssets,
  type MaterialComposition,
  type Operand,
} from './types.ts'
import { vertexDeclarations } from './vertex.ts'
import { interpolationUsage, samplingUsage } from './usage.ts'

export { validateCompositionAssets } from './graph.ts'
export {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  compositionAssetKinds,
  compositionLimits,
  compositionInputs,
  vertexInputs,
  compositionChannels,
  surfaceAttributes,
  unlitAttributes,
  iridescenceThicknessBounds,
  type CompositionPlan,
  type CompositionExpressions,
  type ExpressionStagePlan,
  type CompositionValueType,
  type CompositionParameter,
  type CompositionValue,
  type CompositionArgument,
  type CompositionNode,
  type CompositionFunction,
  type CompositionSurface,
  type CompositionLayer,
  type CompositionCall,
  type CompositionImport,
  type CompositionImports,
  type CompositionAsset,
  type CompositionAssets,
  type MaterialComposition,
  type Operand as CompositionOperand,
  type Instruction as CompositionInstruction,
  type LayerInstruction as CompositionLayerInstruction,
} from './types.ts'
export {
  compositionFunctions,
  compositionOperators,
  type CompositionFunctionName,
  type CompositionOperation,
} from './expressions.ts'
export { displacementSpaces, interpolationModes, type CompositionVertex, type VertexPlan } from './vertex.ts'

export type CompositionOptions = Pick<MaterialProgramOptions, 'id' | 'render' | 'attributes'> & {
  readonly assets?: CompositionAssets
  /** Locations available to mesh streams and authored varyings after reserving renderer inputs. */
  readonly maxInterpolators?: number
}

function prepare(options: CompositionOptions) {
  const { settings, assets } = splitGraphOptions(options)
  const {
    id = 'Composition',
    render,
    attributes,
    maxInterpolators,
  } = readProgramOptions(settings, ['attributes', 'maxInterpolators'])
  if (maxInterpolators !== undefined && (!Number.isSafeInteger(maxInterpolators) || maxInterpolators < 0))
    invalid(
      '/options/maxInterpolators',
      maxInterpolators,
      'nonnegative integer',
      'Specify the number of available interpolation locations.',
    )
  if (
    attributes !== undefined &&
    (!Array.isArray(attributes) || !attributes.every(a => typeof a === 'string'))
  ) {
    invalid('/options/attributes', attributes, 'string[]', 'Provide an array of geometry attribute names.')
  }
  return { id, render, attributes, assets: checkedTemplates(assets), maxInterpolators }
}

function layersFor(raw: Record<string, unknown>, graph: ReturnType<typeof lowerGraph>) {
  const surfaces = names(raw.surfaces, '/surfaces')
  const stack = raw.layers
  if (!Array.isArray(stack) || !stack.length || stack.length > limits.layers) {
    return invalid('/layers', stack, [1, limits.layers], 'List surface layers from bottom to top.')
  }
  const compiled = new Map<string, ReturnType<typeof graph.surface>>(),
    ids = new Set<string>()
  const result = stack.map((source, i) => {
    const at = '/layers/' + i
    const layer = object(source, at, ['id', 'surface', 'mask', 'strength'])
    const key = id(layer.id, at + '/id')
    if (ids.has(key)) invalid(at + '/id', key, 'unique', 'Layer IDs must be unique.')
    ids.add(key)
    const name = lookup(surfaces, layer.surface, at + '/surface')
    if (!compiled.has(name)) compiled.set(name, graph.surface(surfaces[name], '/surfaces/' + name))
    const { fields, mask: inherited } = compiled.get(name)!
    const weight = (key: 'mask' | 'strength') => {
      const path = at + '/' + key
      return expect(graph.read(layer[key] === undefined ? 1 : layer[key], path), path, 'float', coverage)
    }
    const mask = inherited
      ? layer.mask === undefined
        ? inherited
        : graph.combine(inherited, weight('mask'), at)
      : weight('mask')
    return { id: key, fields, mask, strength: weight('strength') }
  })
  used(surfaces, compiled, '/surfaces')
  return result
}

/** Pure, deterministic JSON -> checked instruction streams. Tooling can
 * inspect every reference without loading Three, DOM or a GPU device. */
export function inspectCompositionProgram(
  source: unknown,
  options: CompositionOptions = {},
): CompositionPlan {
  return inspectCompositionGraph(source, options).plan
}

/** Internal, short-lived access to the original root names after full validation.
 * Neither the lookup nor the compilation scopes are retained by ordinary plans. */
export function inspectCompositionGraph(source: unknown, options: CompositionOptions) {
  const { id, render, attributes, assets, maxInterpolators } = prepare(options)
  const raw = object(copyJSON(source), '', [
    'format',
    'model',
    'parameters',
    'textures',
    'functions',
    'imports',
    'nodes',
    'surfaces',
    'layers',
    'vertex',
    'streams',
    'domain',
    'offset',
  ])
  choice(raw.format, [COMPOSITION_FORMAT], '/format')
  const model = choice(raw.model, ['physical', 'unlit'] as const, '/model')
  const parameters = readParameters(raw.parameters)
  const textures = raw.textures === undefined ? undefined : readTextureSlots(raw.textures)
  for (const name of Object.keys(textures ?? {}))
    if (Object.hasOwn(parameters, name)) {
      invalid(
        '/textures/' + name,
        name,
        'distinct names',
        'Textures and parameters must have distinct names.',
      )
    }
  const declarations = vertexDeclarations(raw)
  const graph = lowerGraph(raw, parameters, textures ?? {}, assets, declarations)
  const vertex = declarations.read(graph.read)
  const domain = lowerDomain(raw, graph.read)
  const layers = layersFor(raw, graph)
  const { inputs, derivatives, instructions, vertexInstructions, dependencies, scene } = graph.finish()
  const { streams } = declarations
  const stages = graph.usage()
  // An isolated physical layer can re-enable features that a later layer
  // cleared. Recompute requirements, resources and the key for that draw.
  function assemble(
    layers: CompositionPlan['layers'],
    vertex: CompositionPlan['vertex'],
    preview?:
      | { mode: 'layer' | 'mask' }
      | { mode: 'value'; output: Operand; range: readonly [number, number] },
  ) {
    const display = preview !== undefined && preview.mode !== 'layer'
    const state = display ? { ...render, blend: 'opaque' as const } : render
    const physical = model === 'physical' && !display
    const interpolation = interpolationUsage(vertex, streams, maxInterpolators)
    const customVaryings = interpolation.varyings
    const sampling = samplingUsage(stages, instructions, display ? 'surface' : domain.domain)
    const mesh = Boolean(vertex || streams.length)
    const semantics: MaterialSemantic[] = ['tint']
    const required = new Set(['position'])
    const transmission = physical && physicalFeature(layers, 'transmission')
    // VFX copies UV0 but does not require precomputed tangents. Three can
    // reconstruct its tangent frame from the fragment derivatives of UV0.
    if (inputs.has('uv') || (physical && physicalFeature(layers, 'anisotropy'))) required.add('uv')
    const normal = physical || vertex?.displacement?.space === 'normal' || inputs.has('normal')
    if (physical || (mesh && normal)) required.add('normal')
    if (normal) semantics.push('worldNormal')
    if (inputs.has('view')) semantics.push('viewDirection')
    if (inputs.has('position')) semantics.push('worldPosition')
    if (inputs.has('depth')) semantics.push('eyeDepth')
    if (inputs.has('screenUV') || inputs.has('sceneDepth')) semantics.push('screenUV')
    for (const stream of streams) required.add(stream.attribute)

    const ports = Object.keys(parameters)
    const slots = Object.entries(textures ?? {})
    // The checked instruction stream contains exactly the reachable bodies.
    // Renaming an equivalent asset does not change the shader.
    const variant = JSON.stringify([
      model,
      domain,
      ports.map(name => {
        const { type, min, max, stage } = parameters[name]
        return [name, type, min, max, stage]
      }),
      slots.map(([name, slot]) => [name, slot.colorSpace, slot.stage]),
      instructions,
      layers.map(({ fields, mask, strength }) => [fields, mask, strength]),
      streams,
      vertex,
      vertexInstructions,
      ...(preview ? [preview] : []),
    ])
    const spec: MaterialProgramSpec = finalizeDomain(
      {
        id,
        family: 'CompositionMaterial@1',
        variant,
        parameters,
        ports,
        ...(textures && { textures }),
        ...(dependencies.length > 0 && { dependencies }),
        requirements: {
          sampling,
          outputs: mesh ? ['mesh'] : physical ? ['sprite', 'stretched', 'mesh'] : materialOutputs,
          ...(streams.length > 0 && { streams }),
          ...(customVaryings > 0 && { customVaryings }),
          ...(scene.has('color') && { sceneColor: true }),
          ...((scene.has('depth') || inputs.has('sceneDepth')) && { sceneDepth: true }),
          attributes: [...required],
          semantics,
          usesFragmentDerivatives: physical || derivatives,
          lighting: transmission ? 'transmission' : physical ? 'lit' : 'unlit',
        },
        render: resolveProgramRender(
          materialRenderState({
            localTime: inputs.has('time'),
            displacement: vertex?.displacement?.limit ?? 0,
            ...(transmission && {
              resources: [
                {
                  id: 'opaque-backdrop',
                  kind: 'opaque-backdrop',
                  owner: 'renderer',
                  description:
                    'The transmission pass samples the opaque background in screen space, including its mip levels.',
                },
              ],
            }),
          }),
          state,
        ),
      },
      domain,
      state,
    )
    if (attributes) requireAttributes(id, spec.requirements.attributes, attributes)
    const origins = Object.fromEntries(ports.map(key => [key, '/parameters/' + key + '/default']))
    const plan: CompositionPlan = freeze({
      spec,
      dependencies,
      domain,
      expressions: { ...stages, interpolation },
      ...(vertex && { vertex, vertexInstructions }),
      instructions,
      layers,
      origins,
      source: raw as unknown as MaterialComposition,
    })
    return plan
  }
  return { plan: assemble(layers, vertex), resolved: graph.resolved, assemble }
}
