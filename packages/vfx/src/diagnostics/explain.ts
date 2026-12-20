import { materialCompatibility, type MaterialTarget } from '../compatibility.ts'
import { captureChannelBursts, checkedDefinitions } from '../channels/index.ts'
import { validateSurfaceLayout } from '../surfaces/device.ts'
import { maxCandidates } from '../execution/limits.ts'
import { capturePolicy } from '../execution/pool.ts'
import { check, child, EffectError, fail } from '../error.ts'
import {
  checkedCapabilities,
  executionLimitKeys,
  planExecution,
  type ExecutionOptions,
  type ExecutionPlan,
} from '../execution/index.ts'
import { outputsOf, outputPath } from '../renderers/index.ts'
import type { EffectProgram, MaterialOutput, ParticleOutput } from '../types.ts'
import { planMaterialVariants } from '../variants.ts'
import { explainError, hostHint, type Diagnostic } from './errors.ts'
import { detached, fields, integer } from './json.ts'
import { emitterIssues, idleIssues, outputIssues, renderIssues } from './visibility.ts'

export interface ExplainOptions extends ExecutionOptions {
  /** Omit unknown scene inputs. Explicit false reports incompatible materials. */
  readonly sceneDepth?: boolean
  readonly sceneColor?: boolean
  /** Optional actual vertex attributes keyed by mesh resource id. */
  readonly attributes?: Readonly<Record<string, readonly string[]>>
  readonly streams?: Readonly<Record<string, NonNullable<MaterialTarget['streams']>>>
}

export interface ExplainedOutput {
  readonly name: string
  readonly pointer: string
  readonly material: string
  readonly geometry: MaterialOutput
  readonly mesh?: string
  readonly visible: boolean
  readonly attributes?: readonly string[]
  readonly streams?: MaterialTarget['streams']
  readonly execution?: ExecutionPlan
}

const caps = ['webgpu', 'compute', ...executionLimitKeys]

function projection<T>(value: T, path: string, capture: (input: T) => T): T {
  fields(value, path)
  try {
    return capture(value)
  } catch (error) {
    // Source snapshots use document-relative pointers before validation.
    if (error instanceof EffectError && error.pointer !== path && !error.pointer.startsWith(path + '/'))
      fail(path + error.pointer, error.expected)
    throw error
  }
}

function validate(options: ExplainOptions, program: EffectProgram) {
  fields(options, '/execution', [
    'mode',
    'maxPlays',
    'views',
    'capabilities',
    'vertices',
    'variantBudget',
    'sceneColor',
    'sceneDepth',
    'attributes',
    'streams',
    'pool',
    'batchSubmissions',
    'maxParticles',
    'particleMotion',
    'maxTrails',
    'maxRibbons',
    'depthSurfaces',
    'gpuSurfaces',
    'gpuChannels',
    'channelBursts',
  ])
  if (options.pool !== undefined) capturePolicy(options.pool)
  if (options.batchSubmissions !== undefined)
    check(typeof options.batchSubmissions === 'boolean', '/execution/batchSubmissions', 'expected a boolean')
  if (options.maxParticles !== undefined) {
    integer(options.maxParticles, '/execution/maxParticles', 0)
    check(options.maxParticles <= maxCandidates, '/execution/maxParticles', 'maximum ' + maxCandidates)
  }
  if (options.particleMotion !== undefined)
    check(typeof options.particleMotion === 'boolean', '/execution/particleMotion', 'expected a boolean')
  if (options.maxRibbons !== undefined) integer(options.maxRibbons, '/execution/maxRibbons', 0)
  if (options.maxTrails !== undefined) integer(options.maxTrails, '/execution/maxTrails', 0)
  if (options.depthSurfaces !== undefined) {
    const path = '/execution/depthSurfaces'
    check(Array.isArray(options.depthSurfaces), path, 'expected a list of host surface names')
    const seen = new Set<string>()
    for (const [i, name] of options.depthSurfaces.entries()) {
      check(
        typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name) && !seen.has(name),
        child(path, i),
        'expected a unique host surface name',
      )
      seen.add(name)
    }
  }
  validateSurfaceLayout(options.gpuSurfaces, options.depthSurfaces)
  if (options.streams !== undefined) {
    fields(options.streams, '/execution/streams', program.resources.meshes)
    for (const [mesh, layout] of Object.entries(options.streams)) {
      const path = child('/execution/streams', mesh)
      fields(layout, path)
      for (const [name, type] of Object.entries(layout))
        check(
          name.length && ['float', 'vec2', 'vec3', 'vec4'].includes(type),
          child(path, name),
          'expected a mesh stream type',
        )
    }
  }
  if (options.mode !== undefined)
    check(
      ['auto', 'cpu', 'compute', 'vertex'].includes(options.mode),
      '/execution/mode',
      'unknown execution mode',
    )
  if (options.maxPlays !== undefined) integer(options.maxPlays, '/execution/maxPlays', 1)
  if (options.views !== undefined) integer(options.views, '/execution/views', 1)
  for (const k of ['sceneDepth', 'sceneColor'] as const)
    if (options[k] !== undefined)
      check(typeof options[k] === 'boolean', '/execution/' + k, 'expected a boolean')
  if (options.capabilities !== undefined) {
    fields(options.capabilities, '/execution/capabilities', caps)
    for (const [k, n] of Object.entries(options.capabilities)) {
      const path = child('/execution/capabilities', k)
      if (k === 'compute' || k === 'webgpu') check(typeof n === 'boolean', path, 'expected a boolean')
      else integer(n as number, path, 0)
    }
  }
  if (options.vertices !== undefined) {
    const names: string[] = []
    function visit(p: EffectProgram, prefix: string) {
      for (const [name, l] of Object.entries(p.layers))
        if (l.type === 'emitter') {
          names.push(prefix + name, ...outputsOf(l.settings).map(([id]) => prefix + name + '/' + id))
        }
      for (const part of Object.values(p.parts)) visit(part.program, prefix + part.key + '/')
    }
    visit(program, '')
    fields(options.vertices, '/execution/vertices', names)
    for (const [k, n] of Object.entries(options.vertices)) integer(n, child('/execution/vertices', k), 1)
  }
  if (options.attributes !== undefined) {
    fields(options.attributes, '/execution/attributes', program.resources.meshes)
    for (const [key, attrs] of Object.entries(options.attributes)) {
      const path = child('/execution/attributes', key)
      check(Array.isArray(attrs), path, 'expected a list of attribute names')
      const seen = new Set<string>()
      for (const [i, n] of attrs.entries()) {
        check(
          typeof n === 'string' && n.trim().length && !seen.has(n),
          child(path, i),
          'expected a unique attribute name',
        )
        seen.add(n)
      }
    }
  }
}

/** Inspect compiled source and the planner, without executing callbacks or
 * allocating device resources. All definition pointers are local to an effect. */
export function explainEffect(program: EffectProgram, options: ExplainOptions = {}) {
  return explainPlannedEffect(program, options)
}

/** Internal CLI bridge for shared multi-root reservations. */
export function explainPlannedEffect(
  program: EffectProgram,
  options: ExplainOptions,
  planned?: ReturnType<typeof planExecution>,
) {
  validate(options, program)
  if (options.gpuChannels !== undefined)
    options = { ...options, gpuChannels: projection(options.gpuChannels, '/gpuChannels', checkedDefinitions) }
  if (options.channelBursts !== undefined) {
    check(options.gpuChannels, '/channelBursts', 'channel bursts require device channel definitions')
    options = {
      ...options,
      channelBursts: projection(options.channelBursts, '/channelBursts', captureChannelBursts),
    }
  }
  const limits = checkedCapabilities(options.capabilities)
  const issues: Diagnostic[] = []
  let plans: ReturnType<typeof planExecution> | undefined
  try {
    plans = planned ?? planExecution(program, options)
  } catch (e) {
    if (!(e instanceof EffectError))
      fail('/execution', e instanceof Error ? e.message : 'could not plan execution')
    if (!e.pointer.endsWith('/simulation/stages')) throw e
    // No host route can run these kernels. Expose the signatures and hazards
    // without inventing an executable plan when stage allocation is rejected.
    if (options.pool) issues.push(explainError(e))
  }
  function inspect(p: EffectProgram, prefix: string) {
    const effect = p.definition.id
    const layers = Object.entries(p.layers).map(([layer, l]) => {
      const pointer = child('/layers', layer)
      const plan = l.type === 'emitter' ? plans?.[prefix + layer] : undefined
      const outputs: ExplainedOutput[] = []
      const target = { effect, layer, scope: 'effect', severity: 'info', code: 'host-work' } as const
      issues.push(
        ...idleIssues(p, layer, undefined, plan?.pool?.path === 'pool' ? plan.pool.channelBurst : undefined),
      )
      function link(
        name: string,
        at: string,
        material: string,
        geometry: MaterialOutput,
        o?: ParticleOutput,
      ) {
        const spec = p.materialPlan!.specs[material],
          execution = plan?.outputs[name]
        const mesh = o?.shape.kind === 'mesh' ? o.shape.mesh : undefined
        const attributes = mesh ? options.attributes?.[mesh] : undefined,
          streams = mesh ? options.streams?.[mesh] : undefined
        outputs.push({
          name,
          pointer: at,
          material,
          geometry,
          mesh,
          attributes,
          streams,
          visible: o?.visible !== false,
          execution,
        })
        // Invisible stateless views are absent from the prepared draw list.
        const path = plan?.pool?.path
        if (path === 'stateless' && o?.visible === false) return
        const ports = p.materialPlan!.bindings.filter(b => b.layer === layer && b.output === name)
        const inputs = Object.fromEntries(
          ports.filter(b => b.source === 'param' || b.source === 'data').map(b => [b.input, b.type]),
        )
        const varyingComponents = ports.filter(
          b => (b.source === 'phase' || b.source === 'curve') && b.stage !== 'vertex',
        ).length
        // Preflight runs before the runtime acquires any pool. Preserve known
        // geometry counts even when a missing stage owner precludes planning.
        const key = prefix + layer
        const vertices =
          execution?.cost.vertices ?? options.vertices?.[key + '/' + name] ?? options.vertices?.[key]
        const result = materialCompatibility(spec, {
          output: geometry,
          attributes,
          streams,
          inputs,
          varyingComponents,
          vertices,
          limits,
          resident: path === 'pool' || path === 'stateless',
          scaleAttribute:
            options.mode === 'cpu' ||
            options.mode === 'compute' ||
            execution?.stages.attributes === 'cpu' ||
            execution?.stages.attributes === 'compute',
          sceneColor: options.sceneColor ?? true,
          sceneDepth: options.sceneDepth ?? true,
        })
        for (const issue of result.diagnostics) {
          const geo = issue.code === 'attribute' || issue.code === 'stream'
          issues.push({
            effect,
            layer,
            output: name,
            material,
            scope: 'material',
            pointer: issue.pointer,
            code: geo ? 'geometry-link' : issue.code === 'limit' ? 'device-limit' : 'material-link',
            message: issue.message,
            severity: 'error',
            fix:
              issue.code === 'limit'
                ? 'Reduce mesh stream size or dynamic input widths, or use a device that meets the declared limit.'
                : geo
                  ? 'Supply the required mesh attributes or use a compatible material.'
                  : 'Provide the required scene sampler or select a compatible output and material.',
          })
        }
        if (execution?.path === 'cpu')
          issues.push({
            ...target,
            output: name,
            material,
            pointer: at,
            message: execution.reason,
            fix: hostHint(execution.reason),
          })
        if (execution?.stages.bindings === 'cpu' || execution?.stages.bindings === 'mixed')
          issues.push({
            ...target,
            output: name,
            material,
            pointer: at + '/bindings',
            message: 'Dynamic material bindings require host inputs.',
            fix: 'Review data and parameter sources in the material binding plan.',
          })
      }
      if (l.type === 'emitter') issues.push(...emitterIssues(p, layer, l.settings))
      if (l.type === 'emitter')
        for (const [name, o] of outputsOf(l.settings)) {
          link(name, outputPath(pointer + '/settings', name), o.material, o.shape.kind, o)
          issues.push(...outputIssues(p, layer, name, o))
        }
      if (l.type === 'ribbon' && l.settings) {
        link('main', pointer + '/settings', l.settings.material, 'ribbon')
        issues.push(...renderIssues(p, layer, 'main', l.settings.material))
      }
      for (const [track, motion] of Object.entries(plan?.motionByTrack ?? {})) {
        if (motion.path === 'cpu')
          issues.push({
            ...target,
            track,
            pointer: child('/timeline', track),
            message: motion.reason,
            fix: hostHint(motion.reason),
          })
      }
      if (plan?.stages.data === 'cpu' && p.data?.emitters[layer])
        issues.push({
          ...target,
          pointer: child('/data/emitters', layer),
          message: 'The data plan includes host-side evaluation.',
          fix: 'Inspect the named accesses, phases and attribute lifetimes for this emitter.',
        })
      const simulation = p.simulation?.layers[layer]
      if (simulation?.stagePlan && !plan?.pool)
        issues.push({
          ...target,
          code: 'stage-link',
          pointer: pointer + '/simulation/stages',
          message: 'This stage sequence requires an eligible WebGPU pool and registered kernels.',
          fix: 'Check the stage signatures, supply a pool policy and plan with initialized device limits.',
        })
      // A planned host batch is an affirmative cost choice, not a device fallback.
      if (plan?.pool?.path === 'standard' && plan.pool.pointer !== '/pool/concurrency')
        issues.push({
          ...target,
          code: 'pool-fallback',
          scope: plan.pool.pointer.startsWith('/pool') ? 'renderer' : 'effect',
          pointer: plan.pool.pointer,
          message: plan.pool.reason,
          fix: hostHint(plan.pool.reason),
        })
      return {
        layer,
        type: l.type,
        pointer,
        outputs,
        motionByTrack: plan?.motionByTrack,
        pool: plan?.pool,
        stages: simulation?.stagePlan,
        stageOwner: simulation?.stagePlan
          ? plan?.pool?.path === 'pool'
            ? 'pool'
            : 'unavailable'
          : undefined,
      }
    })
    const tracks = Object.values(p.tracks).map(({ key, rule }) => ({
      name: key,
      pointer: child('/timeline', key),
      rule,
      perActivation: p.bounds[key],
    }))
    return {
      effect,
      path: prefix,
      layers,
      tracks,
      materials: p.materialPlan?.specs ?? {},
      bindings: p.materialPlan?.bindings ?? [],
      accesses: p.data?.accesses ?? [],
      resources: p.resources,
      parts: Object.values(p.parts).map(({ key, rule }) => ({
        name: key,
        pointer: child('/parts', key),
        rule,
      })),
    }
  }
  const effects: ReturnType<typeof inspect>[] = []
  const byProgram = new Map<EffectProgram, ReturnType<typeof planExecution>>()
  function visit(p: EffectProgram, prefix: string) {
    const selected = plans
    if (selected)
      byProgram.set(
        p,
        Object.fromEntries(
          Object.keys(p.layers)
            .filter(k => p.layers[k].type === 'emitter')
            .map(k => [k, selected[prefix + k]]),
        ),
      )
    effects.push(inspect(p, prefix))
    for (const part of Object.values(p.parts)) visit(part.program, prefix + part.key + '/')
  }
  visit(program, '')
  const variants = planMaterialVariants([program], options.variantBudget, byProgram)
  return detached({
    version: 1 as const,
    kind: 'plan' as const,
    effect: program.definition.id,
    device: options.capabilities ? ('supplied' as const) : ('offline' as const),
    maxPlays: options.maxPlays ?? 1,
    views: options.views ?? 1,
    executionAvailable: plans !== undefined,
    effects,
    variants,
    issues,
    ok: issues.every(i => i.severity !== 'error'),
  })
}
export type EffectExplanation = ReturnType<typeof explainEffect>
