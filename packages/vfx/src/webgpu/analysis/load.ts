import { check, child, EffectError, fail } from '../../error.ts'
import { snapshot } from '../../source.ts'
import { captureVariantProfile } from '../../variants.ts'
import { capturePrograms } from '../program.ts'
import { captureTargets } from '../prewarm.ts'
import type { LoadOptions } from '../runtime.ts'
import { captureMaterialBudget, captureShaderBudget } from './index.ts'

/** Both players capture the same authored input before loading any external
 * data. Retain only references to host-owned scene objects and resources. */
export function captureLibraryLoad<T extends Omit<LoadOptions, 'fields' | 'globals'>>(
  definitions: readonly unknown[],
  options: T,
) {
  options.signal?.throwIfAborted()
  check(Array.isArray(definitions) && definitions.length, '/effects', 'expected a nonempty effect list')
  const inputs = Array.from(definitions, (def, index) => {
    try {
      return snapshot(def)
    } catch (error) {
      if (error instanceof EffectError) fail(child('/effects', index) + error.pointer, error.expected)
      throw error
    }
  })
  const captured = {
    ...options,
    targets: captureTargets(options.targets),
    shaderBudget: captureShaderBudget(options.shaderBudget),
    materialBudget: captureMaterialBudget(options.materialBudget),
  }
  const profile = captureVariantProfile(options.variantProfile)
  const source = Array.isArray(options.assets) ? options.assets.slice() : options.assets
  const bindings = options.programs === undefined ? [] : capturePrograms(options.programs)
  return { inputs, options: captured, profile, source, bindings }
}
