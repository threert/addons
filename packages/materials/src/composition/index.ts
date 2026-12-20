import type { MaterialContext } from '../program-types.ts'
import { acquireTextures, type MaterialTextures } from '../material-textures.ts'
import { createLayerStack, type LayerSource, type LayerStack } from '../stack.ts'
import { invalid } from './checks.ts'
import { inspectCompositionProgram, type CompositionOptions } from './plan.ts'
import { validateFragment } from './factory.ts'
import { buildLayers } from './tsl.ts'
import { evaluateExpressions } from './expression-runtime.ts'

export type * from './plan.ts'
export {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  compositionAssetKinds,
  compositionLimits,
  compositionInputs,
  compositionChannels,
  surfaceAttributes,
  unlitAttributes,
  iridescenceThicknessBounds,
  compositionFunctions,
  compositionOperators,
  displacementSpaces,
  interpolationModes,
  inspectCompositionProgram,
  validateCompositionAssets,
} from './plan.ts'
export { createCompositionProgram, type CompositionProgram } from './factory.ts'
export { createCompositionMeshMaterial, type CompositionMeshOptions } from './mesh.ts'

export interface CompositionStack extends LayerStack<string> {
  readonly order: readonly string[]
}

export { createCompositionLibrary, type CompositionLibrary } from '../library.ts'

/** Decorate a borrowed glTF material using the same authored PBR surface
 * functions. The source retains its draw state, tint and alpha. All variants
 * share one set of live inputs until the stack is disposed. */
export function createCompositionStack(
  host: LayerSource,
  source: unknown,
  context: MaterialContext,
  table?: MaterialTextures,
  assets?: CompositionOptions['assets'],
): CompositionStack {
  const plan = inspectCompositionProgram(source, assets ? { assets } : {})
  if (plan.vertex)
    invalid('/vertex', plan.vertex, 'fragment', 'The host layer stack preserves the original vertex program.')
  if (plan.domain.domain !== 'surface')
    invalid('/domain', plan.domain.domain, 'surface', 'Host layer stacks require a surface material.')
  if (plan.source.model !== 'physical')
    invalid('/model', plan.source.model, 'physical', 'The host surface stack requires a physical material.')
  for (const [index, layer] of plan.layers.entries())
    if (layer.fields.opacity !== undefined) {
      const name = plan.source.layers[index].surface
      invalid(
        '/surfaces/' + name + '/opacity',
        layer.fields.opacity,
        'host alpha',
        'The original material supplies opacity for the host surface stack.',
      )
    }
  validateFragment(plan, context)
  const lease = plan.spec.textures && acquireTextures(plan.spec.textures, table)
  try {
    const layers = buildLayers(plan, evaluateExpressions(plan.instructions, plan.spec, context, lease))
    const stack = createLayerStack(host, Object.fromEntries(layers.map(step => [step.id, step.apply])))
    return {
      get size() {
        return stack.size
      },
      order: Object.freeze(layers.map(step => step.id)),
      select: stack.select,
      release: stack.release,
      dispose() {
        try {
          stack.dispose()
        } finally {
          lease?.release()
        }
      },
    }
  } catch (error) {
    lease?.release()
    throw error
  }
}
