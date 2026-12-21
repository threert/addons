import { z } from 'zod'
import {
  librarySchema,
  variantProfileSchema,
  particleWorkloadSchema,
  materialProgramSchema,
  bindingsFor,
  effectSchema,
} from '../src/index.ts'
import {
  COMPOSITION_FORMAT,
  inspectCompositionProgram,
  validateCompositionAssets,
  BSDF_FORMAT,
  inspectBsdfProgram,
} from '@threert/materials/authoring'
import { inspectMaterialProgram } from '@threert/materials/catalog'
import {
  compileLibrary,
  withMaterialSpecs,
  planLibraryExecution,
  planParticleWorkload,
  planMaterialVariants,
  EffectError,
  planStateless,
  prepareVariantBuild,
  compileVariantBuild,
  variantBuildReport,
  variantBudgets,
  materialLobeLimit,
} from '@threert/vfx'
import { explainPlannedEffect, projectExecutionProfiles, record, snapshot } from '@threert/vfx/authoring'

const escapePointer = k => String(k).replaceAll('~', '~0').replaceAll('/', '~1')
const pointer = path => (path.length ? '/' + path.map(escapePointer).join('/') : '')
function inspect(materials, materialAssets) {
  const assets = materialAssets && validateCompositionAssets(materialAssets)
  const plans = new Map()
  for (const [id, { source, ...options }] of Object.entries(materials)) {
    let plan
    try {
      plan =
        source?.format === COMPOSITION_FORMAT
          ? inspectCompositionProgram(source, { ...options, id, ...(assets && { assets }) })
          : source?.format === BSDF_FORMAT
            ? inspectBsdfProgram(source, { ...options, id, ...(assets && { assets }) })
            : inspectMaterialProgram(source, { ...options, id })
      materialProgramSchema.parse(plan.spec)
    } catch (error) {
      const path = error.path ?? ''
      const suffix =
        path === '/options' || path.startsWith('/options/') ? path.slice('/options'.length) : '/source' + path
      error.pointer = path.startsWith('/assets/')
        ? '/materialAssets' + path.slice(7)
        : '/materials/' + escapePointer(id) + suffix
      throw error
    }
    plans.set(id, plan)
  }
  return plans
}

/** Query writable ports while the effect is still being authored. Only the
 * material selection and the requested play interface are needed here. */
export function bindingSchemaFor(source, options) {
  const { bindings, effect, output, poolGeometry, domain } = z
    .strictObject({
      bindings: z.string(),
      domain: z.string().optional(),
      effect: z.string().optional(),
      output: z.string().optional(),
      poolGeometry: z.string().optional(),
    })
    .parse(options)
  if (!source?.materials || !Object.hasOwn(source.materials, bindings))
    throw Error('Unknown material ' + bindings)
  const { materials, materialAssets } = z
    .object({ materials: librarySchema.shape.materials, materialAssets: librarySchema.shape.materialAssets })
    .parse({
      ...(Object.hasOwn(source, 'materialAssets') && { materialAssets: source.materialAssets }),
      materials: { [bindings]: source.materials[bindings] },
    })
  const { spec } = inspect(materials, materialAssets).get(bindings)
  let params
  if (effect !== undefined) {
    const matches = Array.isArray(source.effects) ? source.effects.filter(d => d?.id === effect) : []
    if (matches.length !== 1) throw Error((matches.length ? 'Duplicate effect ' : 'Unknown effect ') + effect)
    params = z.object({ params: effectSchema.shape.params }).parse(matches[0]).params ?? {}
  }
  return bindingsFor(spec, { output, domain, params, poolGeometry })
}

/** Optional authoring-time bridge. No renderer, materials, textures, DOM or device. */
export function link(source, resources = { materials: new Map(), meshes: new Set() }) {
  const parsed = librarySchema.safeParse(source)
  if (parsed.success) return compile(parsed.data, resources)
  // A discriminated union nested inside another union can report only the
  // containing layer. If the compiler can explain this exact branch more
  // precisely, preserve the deeper path. This never accepts rejected input.
  const { issues } = parsed.error
  if (
    issues.length === 1 &&
    issues[0].code === 'invalid_union' &&
    Array.isArray(source?.effects) &&
    source.materials
  ) {
    const root = pointer(issues[0].path)
    try {
      compile(source, resources)
    } catch (detail) {
      if (detail.pointer?.startsWith(root + '/') && detail.expected !== undefined) throw detail
    }
  }
  throw parsed.error
}
function compile(document, resources) {
  const plans = inspect(document.materials, document.materialAssets)
  const table = withMaterialSpecs(
    resources,
    Array.from(plans.values(), p => p.spec),
  )
  try {
    const effects = compileLibrary(document.effects, table)
    return { document, plans, effects, resources: table }
  } catch (error) {
    // Library diagnostics use stable effect IDs at runtime. Locate the same
    // failure in a serialized document by its actual array position.
    const match = error.pointer?.match(/^\/effects\/([^/]+)/)
    if (match) {
      const i = document.effects.findIndex(row => row.id === match[1])
      if (i >= 0) error.pointer = '/effects/' + i + error.pointer.slice(match[0].length)
    }
    throw error
  }
}
// Specialize just the affected definitions, before checking output geometry
// and calculating variants. Never replace a plan in the caller's linked library.
function forBudget(linked, build, budget) {
  if (!budget) return linked
  const plans = new Map(linked.plans)
  const specs = new Map(linked.resources.materials)
  const kept = build && new Set(build.materials)
  for (const [id, limit] of Object.entries(budget.materials ?? {})) {
    if (limit.lobes !== undefined && (!specs.has(id) || (kept && !kept.has(id))))
      throw new EffectError(
        '/materialBudget/materials/' + escapePointer(id),
        'unknown or pruned material ' + id,
      )
  }
  let changed = false
  const assets = linked.document.materialAssets && validateCompositionAssets(linked.document.materialAssets)
  for (const [id, plan] of plans) {
    if (plan.lobeCount === undefined || (kept && !kept.has(id))) continue
    const cap = materialLobeLimit(budget, id)
    if (!cap || cap.limit >= plan.lobeCount) continue
    if (cap.limit === 0) throw new EffectError(cap.pointer, id + ' cannot satisfy a budget of 0 lobes')
    const { source, ...options } = linked.document.materials[id]
    const next = inspectBsdfProgram(source, {
      ...options,
      id,
      maxLobes: cap.limit,
      ...(assets && { assets }),
    })
    materialProgramSchema.parse(next.spec)
    plans.set(id, next)
    specs.set(id, next.spec)
    changed = true
  }
  if (!changed) return linked
  const resources = { ...linked.resources, materials: specs }
  return {
    ...linked,
    plans,
    resources,
    effects: build ? linked.effects : compileLibrary(linked.document.effects, resources),
  }
}
// The compiled layers contain private material and asset references. Keep
// the public authoring report small and only quote a cost for eligible work.
function randomAccess(program) {
  const { ok, globals, cost, reasons, partition } = planStateless(program)
  return { ok, globals, ...(ok ? { cost } : { reasons, ...(partition && { partition }) }) }
}
export function report(linked, options = {}) {
  record(options, '/options', ['device', 'variantProfile', 'workload'])
  if (options.workload === undefined) return inspectTier(linked, options)
  const { workload } = z.object({ workload: particleWorkloadSchema }).parse(options)
  const first = inspectTier(linked, { ...options, workload })
  const attempts = []
  function visit(result) {
    const { build, workload: projection } = result
    attempts.push({ tier: build?.tier ?? null, violations: projection.violations })
    if (projection.fits) return { ...result, workload: { ...projection, attempts } }
  }
  let selected = visit(first)
  if (!selected && first.build && !options.variantProfile.tier) {
    for (const { id, missing } of first.build.checks) {
      if (missing.length || id === first.build.tier) continue
      selected = visit(
        inspectTier(linked, {
          ...options,
          workload,
          variantProfile: { ...options.variantProfile, tier: id },
        }),
      )
      if (selected) break
    }
  }
  if (selected) return selected
  const issues = attempts.map(
    ({ tier, violations }) =>
      (tier ?? 'default') +
      ' ' +
      violations.map(v => v.counter + ' ' + (v.value ?? 'unknown') + ' (limit ' + v.limit + ')').join(', '),
  )
  throw new EffectError(
    '/workload/budget/' + attempts[0].violations[0].counter,
    'No tier fits the particle workload. ' + issues.join('. '),
  )
}

function inspectTier(linked, options) {
  if (options.device !== undefined) record(options.device, '/execution')
  const device = options.device === undefined ? undefined : snapshot(options.device)
  let build
  if (options.variantProfile !== undefined) {
    const { variantProfile } = z.object({ variantProfile: variantProfileSchema }).parse(options)
    build = prepareVariantBuild(linked.document.effects, variantProfile, device?.capabilities)
  }
  const { materialBudget: host, ...execution } = device ?? {}
  const { materialBudget, variantBudget } = variantBudgets(build, execution.variantBudget, undefined, host)
  linked = forBudget(linked, build, materialBudget)
  const effects = build ? compileVariantBuild(build, linked.resources) : linked.effects
  const programs = [...effects.values()]
  const requiresPool = programs.some(program =>
    Object.values(program.layers).some(
      layer => layer.type === 'emitter' && (layer.settings.meshSelection || layer.simulation?.stages),
    ),
  )
  // Choose an explicit offline model only when the document mandates a device
  // simulator. The measured device limits are supplied at load time.
  const inferDevice = requiresPool && !device && !build
  const requested = inferDevice
    ? { capabilities: { webgpu: true, compute: true }, pool: { mode: 'auto' } }
    : execution
  const settings = { ...requested, variantBudget }
  const plan = options.workload && planParticleWorkload(programs, options.workload, settings)
  const model = plan?.model ?? requested
  const { roots, pools, ribbons } = plan?.execution ?? planLibraryExecution(programs, settings)
  const diagnostics = {}
  if (device || build) {
    const individual = { ...model, variantBudget: undefined }
    const byProgram = projectExecutionProfiles(effects, individual)
    for (const [id, program] of effects) {
      const explanation = explainPlannedEffect(
        program,
        byProgram.get(program) ?? individual,
        roots.get(program),
      )
      const failure = explanation.issues.find(issue => issue.severity === 'error')
      if (failure) throw new EffectError(failure.pointer, failure.message)
      if (explanation.issues.length) diagnostics[id] = explanation.issues
    }
  }
  const retained = build && new Set(build.materials)
  return {
    ...(plan
      ? { workload: plan.projection, executionProfile: { ...device, ...model } }
      : (device || inferDevice) && { executionProfile: device ?? model }),
    ...(ribbons && { ribbons }),
    ...(build && { build: variantBuildReport(build, linked.plans.keys()) }),
    ...(Object.keys(diagnostics).length > 0 && { diagnostics }),
    ok: true,
    ...(linked.document.globals && { globals: linked.document.globals }),
    variants: planMaterialVariants(programs, variantBudget, pools),
    materials: Object.fromEntries(
      [...linked.plans]
        .filter(([id]) => !retained || retained.has(id))
        .map(([id, { spec, origins, lobeCount, merged, layers, baseId }]) => {
          const { family, variant, requirements, render, ports } = spec
          return [
            id,
            {
              family,
              variant,
              domain: spec.domain ?? 'surface',
              ...(spec.dependencies && { dependencies: spec.dependencies }),
              ...(lobeCount !== undefined && {
                scattering: {
                  lobes: lobeCount,
                  base: baseId,
                  merged: merged.map(l => l.id),
                  layers: layers.map(l => l.id),
                },
              }),
              requirements,
              render,
              ports,
              origins,
              ...(spec.textures && { textures: spec.textures }),
            },
          ]
        }),
    ),
    effects: Object.fromEntries(
      Array.from(effects, ([key, program]) => [
        key,
        {
          ...(program.definition.params && { params: program.definition.params }),
          resources: program.resources,
          bindings: program.materialPlan?.bindings ?? [],
          execution: roots.get(program),
          stateless: randomAccess(program),
        },
      ]),
    ),
  }
}
