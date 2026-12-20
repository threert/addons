import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import {
  librarySchema,
  variantProfileSchema,
  materialProgramSchema,
  bindingsFor,
  effectSchema,
  id as identifier,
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
  record(options, '/options', ['device', 'variantProfile'])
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
  const model = inferDevice
    ? { capabilities: { webgpu: true, compute: true }, pool: { mode: 'auto' } }
    : execution
  const { roots, pools, ribbons } = planLibraryExecution(programs, { ...model, variantBudget })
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
    ...((device || inferDevice) && { executionProfile: device ?? model }),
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
// Only the command line may name files. Imported documents cannot issue I/O.
function readDocument(file) {
  const bytes = readFileSync(file === '-' ? 0 : file)
  return JSON.parse(
    bytes.toString(bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, ''),
  )
}
function attachAssets(source, items = []) {
  if (!items.length) return source
  const dict = z.record(identifier, z.unknown())
  const parsed = z.object({ materialAssets: dict.exactOptional() }).parse(source)
  const assets = new Map(Object.entries(parsed.materialAssets ?? {}))
  for (const [i, pair] of items.entries()) {
    const at = pair.indexOf('='),
      id = pair.slice(0, at),
      file = pair.slice(at + 1)
    if (at <= 0 || !file || file === '-' || !identifier.safeParse(id).success || assets.has(id)) {
      throw Object.assign(Error('Expected a unique id=file.json argument'), {
        pointer: '/material-asset/' + i,
      })
    }
    try {
      assets.set(id, readDocument(file))
    } catch (error) {
      error.pointer = '/materialAssets/' + escapePointer(id)
      throw error
    }
  }
  return { ...source, materialAssets: Object.fromEntries(assets) }
}
function failures(error) {
  if (error instanceof z.ZodError)
    return error.issues.flatMap(i =>
      i.code === 'unrecognized_keys'
        ? i.keys.map(key => ({ pointer: pointer([...i.path, key]), expected: 'Unknown field' }))
        : [{ pointer: pointer(i.path), expected: i.message }],
    )
  return [{ pointer: error.pointer ?? error.path ?? '', expected: error.expected ?? error.message }]
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        mesh: { type: 'string', multiple: true },
        bindings: { type: 'string' },
        effect: { type: 'string' },
        output: { type: 'string', multiple: true },
        'pool-geometry': { type: 'string', multiple: true },
        'material-asset': { type: 'string', multiple: true },
        domain: { type: 'string', multiple: true },
        bundle: { type: 'boolean' },
        device: { type: 'string' },
        'variant-profile': { type: 'string' },
      },
    })
    if (values.domain) {
      if (values.domain.length !== 1) throw Error('Choose one material domain')
      values.domain = values.domain[0]
    }
    if (values['pool-geometry']) {
      if (values['pool-geometry'].length !== 1) throw Error('Choose one pool geometry')
      values.poolGeometry = values['pool-geometry'][0]
      delete values['pool-geometry']
    }
    const files = [positionals[0], values.device, values['variant-profile']]
    const query = values.bindings !== undefined
    const selection = values.device !== undefined || values['variant-profile'] !== undefined
    if (
      positionals.length !== 1 ||
      files.includes('') ||
      files.filter(file => file === '-').length > 1 ||
      ((values.mesh || values.bundle) && query) ||
      (selection && (values.bundle || query)) ||
      (!query &&
        (values.domain !== undefined ||
          values.output !== undefined ||
          values.effect !== undefined ||
          values.poolGeometry !== undefined))
    )
      throw Error(
        'node tools/link.mjs file.library.json [--material-asset id=file.json ...] [--mesh id ...] [--device device.json] [--variant-profile tiers.json] [--bundle] [--bindings name [--domain screen|decal|surface|distortion] [--effect id] [--output sprite|stretched|mesh|trail|ribbon|pool] [--pool-geometry sprite|stretched|mesh|trail]]',
      )
    if (values.output) {
      if (values.output.length !== 1) throw Error('Choose one output kind')
      values.output = values.output[0]
    }
    const source = attachAssets(readDocument(positionals[0]), values['material-asset'])
    delete values['material-asset']
    const meshes = new Set()
    for (const [i, name] of (values.mesh ?? []).entries()) {
      if (!identifier.safeParse(name).success || meshes.has(name)) {
        const error = new Error('Expected a unique mesh identifier')
        error.pointer = '/mesh/' + i
        throw error
      }
      meshes.add(name)
    }
    let output
    if (values.bindings !== undefined) {
      output = z.toJSONSchema(bindingSchemaFor(source, values), {
        io: 'input',
        reused: 'ref',
        target: 'draft-2020-12',
      })
    } else {
      const linked = link(source, { materials: new Map(), meshes })
      output = values.bundle
        ? linked.document
        : report(linked, {
            ...(values.device && { device: readDocument(values.device) }),
            ...(values['variant-profile'] && { variantProfile: readDocument(values['variant-profile']) }),
          })
    }
    console.log(JSON.stringify(output, null, 2))
  } catch (error) {
    console.error(JSON.stringify({ ok: false, errors: failures(error) }, null, 2))
    process.exitCode = 1
  }
}
