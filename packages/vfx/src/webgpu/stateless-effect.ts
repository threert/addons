import type { WebGPURenderer } from 'three/webgpu'
import { check, fail } from '../error.ts'
import { id } from '../source.ts'
import { planStateless } from '../stateless/plan.ts'
import {
  captureVariantBudget,
  compileVariantBuild,
  planMaterialVariants,
  statelessVariantPlans,
  variantBudgets,
  type MaterialVariantBudget,
  type MaterialVariantReport,
  type variantBuildReport,
} from '../variants.ts'
import { prepareVariantLibrary } from './analysis/build.ts'
import { captureLibraryLoad } from './analysis/load.ts'
import { releaseDrawResources } from './release.ts'
import type { LoadOptions } from './runtime.ts'
import {
  createStatelessRenderer,
  type StatelessRenderer,
  type StatelessRendererOptions,
} from './stateless/index.ts'

export interface StatelessEffectOptions
  extends Omit<StatelessRendererOptions, 'assets' | 'program'>,
    Pick<LoadOptions, 'assets' | 'programs' | 'variantProfile'> {
  readonly variantBudget?: MaterialVariantBudget
}
export interface StatelessEffect extends StatelessRenderer {
  readonly variants: MaterialVariantReport
  readonly build: ReturnType<typeof variantBuildReport>
}

/** Compile one ordinary burst effect for random access. Device tiers and
 * shader budgets use the same loader as VfxRuntime. Caller assets stay
 * borrowed, internally loaded resources live until dispose or rollback. */
export async function createStatelessEffect(
  renderer: WebGPURenderer,
  definition: unknown,
  input: StatelessEffectOptions,
): Promise<StatelessEffect> {
  const { inputs, options, source, bindings, profile } = captureLibraryLoad([definition], input)
  const key = inputs[0].id
  id(key, '/effects/0/id')
  const limit = captureVariantBudget(options.variantBudget)
  const signal = options.signal ?? new AbortController().signal
  const { resources, owned, build, report, materialBudget } = await prepareVariantLibrary(
    inputs,
    source,
    bindings,
    profile ?? { entries: [key] },
    renderer,
    signal,
    options.materialBudget,
  )
  let instance: StatelessRenderer | undefined
  try {
    signal.throwIfAborted()
    check(build && report, '/variantProfile', 'missing selected entry')
    const program = compileVariantBuild(build, resources.resources).get(key)
    check(program, '/variantProfile/entries', 'expected the supplied effect')
    const { variantBudget, shaderBudget } = variantBudgets(build, limit, options.shaderBudget)
    const { maxPlays, maxParticles, maxDraws, maxBytes, maxBursts } = options
    const plan = planStateless(program, { maxPlays, maxParticles, maxDraws, maxBytes, maxBursts })
    const [issue] = plan.reasons
    if (issue) fail(issue.pointer, issue.message)
    const variants = planMaterialVariants([program], variantBudget, statelessVariantPlans(program, plan))
    const view = (instance = await createStatelessRenderer(renderer, {
      ...options,
      program,
      assets: resources,
      materialBudget,
      shaderBudget,
    }))
    signal.throwIfAborted()
    let disposed = false
    return {
      root: view.root,
      plan: view.plan,
      shaders: view.shaders,
      build: report,
      variants,
      setTriggers: triggers => view.setTriggers(triggers),
      seek: (time, seek) => view.seek(time, seek),
      get disposed() {
        return disposed
      },
      dispose() {
        if (disposed) return
        disposed = true
        releaseDrawResources([view, owned])
      },
    }
  } catch (error) {
    return releaseDrawResources([instance, owned], error)
  }
}
