import { check, child, fail } from '../error.ts'
import { outputDiagnostics } from '../compatibility.ts'
import { freeze } from '../source.ts'
import { outputPath, outputsOf } from '../renderers/index.ts'
import { meshSelectionOf } from '../sorting/pool.ts'
import { materialDependencies, type MaterialDependencies, type VariantPart } from './dependencies.ts'
import {
  declaredCost,
  libraryCost,
  resourceLayout,
  statelessShader,
  type MaterialVariantBudget,
  type MaterialVariantSite,
} from './variants.ts'
import { statelessEmitters, type StatelessLayer, type StatelessPlan } from '../stateless/plan.ts'
import type {
  BeamBinding,
  BlendComponent,
  Curve,
  EffectProgram,
  MaterialBinding,
  MaterialOutput,
  MaterialProgramSpec,
} from '../types.ts'

/** One linked output. Resident rows and analytic launches use distinct vertex programs. */
export interface MaterialVariantUse {
  readonly spec: MaterialProgramSpec
  readonly output: MaterialOutput | 'pool' | 'stateless'
  /** Pool views can use different vertex programs over the same rows. */
  readonly poolGeometry?: 'sprite' | 'stretched' | 'mesh' | 'trail'
  readonly statelessGeometry?: 'sprite' | 'stretched' | 'mesh'
  /** A mesh selection reads the same order buffer as a sorted view. */
  readonly meshSelection?: boolean
  readonly sorted?: boolean
  readonly bindings?: Readonly<Record<string, MaterialBinding | BeamBinding>>
}
type LinkedUse = MaterialVariantUse & {
  readonly site?: MaterialVariantSite
  readonly poolTrailWidth?: Curve
  readonly launch?: { readonly parameters: readonly string[]; readonly shader: unknown }
}
export interface MaterialVariantGroup {
  readonly family: string
  readonly variant: string
  readonly output: MaterialVariantUse['output']
  readonly geometry: MaterialOutput
  readonly shaderKey: string
  readonly stateKey: string
  readonly materials: readonly string[]
  readonly uses: number
  readonly sites: readonly MaterialVariantSite[]
  readonly cost: Readonly<ReturnType<typeof declaredCost>>
}
export interface MaterialVariantReport {
  readonly uses: number
  readonly materials: number
  readonly shaders: number
  readonly pipelines: number
  readonly groups: readonly MaterialVariantGroup[]
  readonly costs: Readonly<ReturnType<typeof libraryCost>>
  readonly dependencies: readonly MaterialDependencies[]
  readonly parts: readonly VariantPart[]
}

function component(b: BlendComponent) {
  return [b.operation, b.srcFactor, b.dstFactor]
}
function stateKey({ render: r }: MaterialProgramSpec) {
  const b = r.blend
  return JSON.stringify([
    b === 'opaque' ? b : [component(b.color), component(b.alpha)],
    r.coverage,
    r.side,
    r.depthTest,
    r.depthWrite,
    r.colorWrite,
    r.depthBias ? [r.depthBias.factor, r.depthBias.units] : null,
  ])
}
function channel(v: MaterialBinding | BeamBinding, use: LinkedUse, at: string) {
  if (typeof v === 'number' || Array.isArray(v)) return 'uniform'
  if ('curve' in v) return 'sample' in v && v.sample === 'stepStart' ? 'previous' : 'curve'
  if ('particle' in v && v.particle === 'phase') return 'phase'
  if (use.output === 'stateless') {
    // Packed constants are vertex literals. Parameters are addressed by
    // column in the shared trigger table, independent of their public names.
    const lanes = 'components' in v ? v.components : [v]
    return lanes.map((lane, i) => {
      if (typeof lane === 'number') return lane
      const pointer = 'components' in v ? child(at + '/components', i) : at
      check('param' in lane, pointer, 'expected a launch parameter, constant, phase or curve')
      const column = use.launch?.parameters.indexOf(lane.param)
      check(column !== -1, pointer, 'missing launch parameter')
      return ['launch', column]
    })
  }
  if (use.output !== 'pool') return 'stream'
  if ('components' in v) {
    // A pool reads the packed vector from one storage slot when any lane
    // needs particle data. Parameters always stay live uniforms.
    const storage = v.components.some(l => typeof l !== 'number' && !('param' in l))
    return v.components.map(l => (typeof l !== 'number' && 'param' in l ? 'p' : storage ? 's' : 'u')).join('')
  }
  return 'param' in v ? 'parameter' : 'storage'
}
function geometry(use: MaterialVariantUse) {
  if (use.output === 'pool') return use.poolGeometry ?? 'sprite'
  if (use.output === 'stateless') return use.statelessGeometry ?? 'sprite'
  return use.output
}
function shaderKey(use: LinkedUse, at: string) {
  const { spec, output, bindings = {}, sorted, poolGeometry } = use
  const { requirements: r } = spec
  if (poolGeometry !== undefined)
    check(
      output === 'pool' && ['mesh', 'stretched', 'sprite', 'trail'].includes(poolGeometry),
      at + '/poolGeometry',
      'expected a pool sprite, stretched sprite, mesh or trail',
    )
  if (use.statelessGeometry !== undefined)
    check(
      output === 'stateless' && ['mesh', 'stretched', 'sprite'].includes(use.statelessGeometry),
      at + '/statelessGeometry',
      'expected a stateless sprite, stretched sprite or mesh',
    )
  if (use.meshSelection !== undefined)
    check(
      typeof use.meshSelection === 'boolean' &&
        (!use.meshSelection || (output === 'pool' && poolGeometry === 'mesh')),
      at + '/meshSelection',
      'mesh selection requires a resident mesh',
    )
  if (sorted !== undefined) check(typeof sorted === 'boolean', at + '/sorted', 'expected a boolean')
  if (sorted) check(output !== 'stateless', at + '/sorted', 'stateless draws cannot reorder particles')
  const issue = outputDiagnostics(spec, { output: geometry(use) })[0]
  if (issue) fail(at + '/output', issue.message)
  const inputs = Object.keys(bindings)
    .sort()
    .map(name => {
      const port = spec.parameters[name]
      check(port?.animatable, child(at + '/bindings', name), 'unavailable material port')
      const source = channel(bindings[name], use, child(at + '/bindings', name))
      // Literal values are CPU-clipped. Streamed values and curves run the
      // bounds checks in the graph. Their limits are uniforms.
      const bounded = source !== 'uniform'
      return [
        name,
        port.stage,
        port.type,
        source,
        bounded && (port.type === 'color' || port.min !== undefined),
        bounded && (port.type === 'color' || port.max !== undefined),
      ]
    })
  // Tuple keys are stable across JSON property order and arbitrary feature strings.
  const { resources, slots } = resourceLayout(spec)
  return JSON.stringify([
    spec.family,
    spec.variant,
    output,
    inputs,
    [...r.attributes].sort(),
    (r.streams ?? []).map(s => [s.attribute, s.type, s.stage]).sort(),
    [...r.semantics].sort(),
    r.lighting,
    !!r.sceneColor,
    !!r.sceneDepth,
    !!r.usesFragmentDerivatives,
    resources,
    slots,
    spec.domain ?? 'surface',
    r.customVaryings ?? 0,
    // Resident trails always remap their slot. Their width curve is emitted
    // directly into vertex WGSL, independently of simulation history policy.
    ...(output === 'pool'
      ? [
          geometry(use),
          poolGeometry === 'trail' ? (use.poolTrailWidth ?? null) : !!sorted || !!use.meshSelection,
        ]
      : []),
    ...(output === 'stateless' ? [geometry(use), use.launch?.shader] : []),
  ])
}

/** Group declared shader interfaces and fixed states before device allocation.
 * Keys describe logical demand. Never share native instances by these keys.
 * Scene, batch packing, attachment formats and factory code can affect compilation. */
export function inspectMaterialVariants(
  uses: readonly MaterialVariantUse[],
  budget?: MaterialVariantBudget,
): MaterialVariantReport {
  return inspect(uses, budget, false)
}

function inspect(
  uses: readonly LinkedUse[],
  budget: MaterialVariantBudget | undefined,
  linked: boolean,
  parts: VariantPart[] = [],
): MaterialVariantReport {
  const shaders = new Set<string>(),
    ids = new Set<string>()
  let instances = 0
  const groups = new Map<
    string,
    {
      use: MaterialVariantUse
      shaderKey: string
      stateKey: string
      specs: Map<MaterialProgramSpec, number>
      count: number
      instances: number
      sortedUses: number
      sites: MaterialVariantSite[]
    }
  >()
  for (const [i, use] of uses.entries()) {
    const shader = shaderKey(use, child('/uses', i)),
      state = stateKey(use.spec)
    const key = JSON.stringify([shader, state])
    let group = groups.get(key)
    if (!group) {
      group = {
        use,
        shaderKey: shader,
        stateKey: state,
        specs: new Map(),
        count: 0,
        instances: 0,
        sortedUses: 0,
        sites: [],
      }
      groups.set(key, group)
      shaders.add(shader)
    }
    ids.add(use.spec.id)
    group.specs.set(use.spec, (group.specs.get(use.spec) ?? 0) + 1)
    group.count++
    if (use.sorted) group.sortedUses++
    if (linked && use.site) {
      instances += use.site.instances
      check(
        Number.isSafeInteger(instances),
        use.site.pointer,
        'library instance count exceeds safe integer precision at ' + use.site.effect,
      )
      group.sites.push(use.site)
      group.instances += use.site.instances
    } else group.instances++
  }
  const counts = { uses: uses.length, materials: ids.size, shaders: shaders.size, pipelines: groups.size }
  const ordered = [...groups.keys()].sort().map(key => groups.get(key)!)
  const rows = ordered.map(({ use, shaderKey, stateKey, specs, count, instances, sortedUses, sites }) => {
    const materials = new Set([...specs.keys()].map(spec => spec.id))
    sites.sort((a, b) =>
      a.effect === b.effect
        ? a.pointer === b.pointer
          ? 0
          : a.pointer < b.pointer
            ? -1
            : 1
        : a.effect < b.effect
          ? -1
          : 1,
    )
    return {
      family: use.spec.family,
      variant: use.spec.variant,
      output: use.output,
      geometry: geometry(use),
      shaderKey,
      stateKey,
      materials: [...materials].sort(),
      uses: count,
      sites,
      cost: declaredCost(use, instances, sortedUses),
    }
  })
  parts.sort((a, b) =>
    a.parent === b.parent ? (a.part === b.part ? 0 : a.part < b.part ? -1 : 1) : a.parent < b.parent ? -1 : 1,
  )
  return freeze({
    ...counts,
    groups: rows,
    costs: libraryCost(rows, counts, budget),
    parts,
    dependencies: materialDependencies(ordered.map(g => g.specs)),
  })
}

/** Accept the planner's full layer decisions or the renderer's pool projection. */
type Residency = {
  readonly path: 'pool' | 'standard' | 'stateless'
  readonly stateless?: readonly StatelessLayer[]
  readonly seekable?: boolean
  readonly batchSlots?: number
}
export type MaterialVariantPlans = ReadonlyMap<
  EffectProgram,
  Readonly<Record<string, Residency | { readonly pool?: Residency }>>
>

/** The seekable renderer shares the same shader accounting as automatic
 * layer selection. Inactive or hidden layers do not construct draws. */
export function statelessVariantPlans(program: EffectProgram, plan: StatelessPlan): MaterialVariantPlans {
  const groups: Record<string, { path: 'stateless'; stateless: StatelessLayer[]; seekable: true }> =
    Object.create(null)
  for (const key of Object.keys(program.layers))
    groups[key] = { path: 'stateless', stateless: [], seekable: true }
  for (const group of plan.layers) groups[group.key].stateless.push(group)
  return new Map([[program, groups]])
}

/** Count each compiled child once, independent of its number of plays or triggers. */
export function planMaterialVariants(
  roots: readonly EffectProgram[],
  budget?: MaterialVariantBudget,
  plans?: MaterialVariantPlans,
) {
  const uses: LinkedUse[] = [],
    parts: VariantPart[] = []
  visit(roots, plans, (_p, use) => uses.push(use), parts)
  return inspect(uses, budget, true, parts)
}

/** Internal projection for the execution planner. Use compiled identity, not
 * effect names, to distinguish separately compiled versions of a child. */
export function visitVariantSites(
  roots: readonly EffectProgram[],
  plans: MaterialVariantPlans,
  accept: (
    p: EffectProgram,
    site: MaterialVariantSite,
    spec: MaterialProgramSpec,
    shader: string,
    state: string,
  ) => void,
) {
  let index = 0
  visit(roots, plans, (p, use) =>
    accept(p, use.site!, use.spec, shaderKey(use, child('/uses', index++)), stateKey(use.spec)),
  )
}

function visit(
  roots: readonly EffectProgram[],
  plans: MaterialVariantPlans | undefined,
  accept: (p: EffectProgram, use: LinkedUse) => void,
  parts?: VariantPart[],
) {
  const visited = new Set<EffectProgram>()
  function add(program: EffectProgram, root: EffectProgram, prefix: string) {
    if (visited.has(program)) return
    visited.add(program)
    const plan = program.materialPlan
    let candidates: ReturnType<typeof statelessEmitters> | undefined
    const counts = new Map<string, number>()
    const widths = new Map<string, Map<number, number>>()
    for (const { key, rule } of Object.values(program.tracks)) {
      counts.set(
        rule.layer,
        (counts.get(rule.layer) ?? 0) + (rule.kind === 'burst' ? program.bounds[key].particles : 1),
      )
      if (rule.kind === 'burst') {
        const layer = widths.get(rule.layer) ?? new Map<number, number>()
        layer.set(rule.count, (layer.get(rule.count) ?? 0) + program.bounds[key].particles)
        widths.set(rule.layer, layer)
      }
    }
    if (plan)
      for (const [name, layer] of Object.entries(program.layers)) {
        const pointer = child('/layers', name) + '/settings'
        const source = { effect: program.definition.id, layer: name, instances: counts.get(name) ?? 0 }
        if (layer.type === 'ribbon' && layer.settings) {
          const { material, bindings } = layer.settings
          accept(program, {
            spec: plan.specs[material],
            output: 'ribbon',
            bindings,
            site: { ...source, output: 'main', material, pointer, sorted: false },
          })
        }
        if (layer.type === 'emitter')
          for (const [output, o] of outputsOf(layer.settings)) {
            const selected = plans?.get(program)?.[name] ?? plans?.get(root)?.[prefix + name]
            const residency =
              selected && ('pool' in selected ? selected.pool : 'path' in selected ? selected : undefined)
            const resident = residency?.path === 'pool'
            const kind = o.shape.kind
            if (residency?.path === 'stateless') {
              const at = outputPath(pointer, output)
              // A path-only projection can recover default groups from the
              // compiled timeline. Full plans carry the selected tick rate.
              let groups = residency.stateless
              if (!groups) {
                const candidate = (candidates ??= statelessEmitters(program)).get(name)!
                if (candidate.issue) fail(candidate.issue.pointer, candidate.issue.message)
                groups = candidate.groups
              }
              for (const group of groups) {
                if (!group.outputs.includes(output)) continue
                check(kind !== 'trail' && !o.sort, at, 'expected an unordered stateless particle output')
                const instances = widths.get(name)?.get(group.count) ?? 0
                accept(program, {
                  spec: plan.specs[o.material],
                  output: 'stateless',
                  bindings: o.bindings,
                  statelessGeometry: kind,
                  launch: {
                    parameters: group.parameters,
                    shader: statelessShader(
                      group,
                      layer,
                      o,
                      !!residency.seekable,
                      residency.batchSlots,
                      groups.length > 1,
                    ),
                  },
                  site: {
                    ...source,
                    instances,
                    burstCount: group.count,
                    output,
                    material: o.material,
                    pointer: at,
                    sorted: false,
                    ...(o.shape.kind === 'mesh' && { mesh: o.shape.mesh }),
                  },
                })
              }
              continue
            }
            const selection = resident ? meshSelectionOf(layer.settings, output) : undefined
            accept(program, {
              spec: plan.specs[o.material],
              output: resident ? 'pool' : kind,
              bindings: o.bindings,
              poolGeometry: resident ? kind : undefined,
              sorted: !!o.sort,
              meshSelection: !!selection,
              ...(resident && o.shape.kind === 'trail' && { poolTrailWidth: o.shape.width }),
              site: {
                ...source,
                output,
                material: o.material,
                pointer: outputPath(pointer, output),
                sorted: !!o.sort,
                ...(o.shape.kind === 'mesh' && { mesh: o.shape.mesh }),
                ...(selection && { selection: selection.by }),
              },
            })
          }
      }
    for (const { key, program: part } of Object.values(program.parts)) {
      parts?.push({ parent: program.definition.id, part: key, child: part.definition.id })
      add(part, root, prefix + key + '/')
    }
  }
  for (const p of roots) add(p, p, '')
}
