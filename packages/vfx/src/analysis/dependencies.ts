import { check, child } from '../error.ts'
import { freeze, id, record } from '../source.ts'
import type { MaterialVariantGroup, MaterialVariantReport } from '../variants.ts'
import type { MaterialProgramSpec } from '../types.ts'
import { captureLimits, enforceLimits } from './limits.ts'

export interface MaterialDependencies {
  readonly material: string
  readonly uses: number
  /** Indices into this project's groups. One material may participate in
   * many states and two versions of a spec may have the same id. */
  readonly groups: readonly number[]
  readonly assets: readonly string[]
  readonly textures: readonly string[]
}
export interface VariantPart {
  readonly parent: string
  readonly part: string
  readonly child: string
}
export interface VariantProject {
  readonly id: string
  readonly variants: MaterialVariantReport
}
const kinds = ['asset', 'texture', 'mesh', 'material', 'effect'] as const
export interface VariantChange {
  readonly project?: string
  readonly kind: (typeof kinds)[number]
  readonly id: string
}

/** Asset identity remains independent from shader identity. */
export function materialDependencies(
  groups: readonly ReadonlyMap<MaterialProgramSpec, number>[],
): MaterialDependencies[] {
  type Row = MaterialDependencies & { uses: number; groups: number[] }
  const materials = new Map<string, Row>(),
    bySpec = new Map<MaterialProgramSpec, Row>()
  for (const [index, specs] of groups.entries())
    for (const [spec, count] of specs) {
      let row = bySpec.get(spec)
      if (!row) {
        const assets = [...new Set(spec.dependencies)].sort()
        const names = new Set(Object.values(spec.textures ?? {}).map(slot => slot.resource))
        for (const r of spec.render.resources) if (r.kind === 'texture') names.add(r.id)
        const textures = [...names].sort()
        const key = JSON.stringify([spec.id, assets, textures])
        row = materials.get(key)
        if (!row) materials.set(key, (row = { material: spec.id, uses: 0, groups: [], assets, textures }))
        bySpec.set(spec, row)
      }
      row.uses += count
      if (row.groups.at(-1) !== index) row.groups.push(index)
    }
  return [...materials.keys()].sort().map(key => materials.get(key)!)
}

const pipeline = (g: MaterialVariantGroup) => JSON.stringify([g.shaderKey, g.stateKey])
const growthKeys = ['addedShaders', 'addedPipelines'] as const
export type VariantGrowthBudget = Readonly<Partial<Record<(typeof growthKeys)[number], number>>>

function list(input: unknown, path: string) {
  check(Array.isArray(input), path, 'expected a list')
}

/** Check the tables read from an offline report before following references
 * or applying a budget. Device measurements remain independent. */
function checkGroups(report: MaterialVariantReport, path: string) {
  record(report, path)
  list(report.groups, path + '/groups')
  const seen = new Set<string>()
  let uses = 0
  for (const [i, g] of report.groups.entries()) {
    const p = child(path + '/groups', i)
    record(g, p)
    for (const key of ['shaderKey', 'stateKey', 'family'] as const)
      check(typeof g[key] === 'string' && g[key].length, child(p, key), 'expected a key')
    const key = pipeline(g)
    check(!seen.has(key), p, 'duplicate variant group')
    seen.add(key)
    check(Number.isSafeInteger(g.uses) && g.uses > 0, p + '/uses', 'expected a positive use count')
    uses += g.uses
    list(g.materials, p + '/materials')
    check(
      g.materials.length && g.materials.every(m => typeof m === 'string'),
      p + '/materials',
      'expected materials',
    )
    list(g.sites, p + '/sites')
    check(!g.sites.length || g.sites.length === g.uses, p + '/sites', 'expected an output site per use')
    for (const [j, site] of g.sites.entries()) {
      const at = child(p + '/sites', j)
      record(site, at)
      for (const field of ['effect', 'material', 'pointer'] as const)
        check(typeof site[field] === 'string', child(at, field), 'expected an output reference')
    }
  }
  check(report.uses === uses, path + '/uses', 'variant group use counts do not match')
}

/** Additions consume a budget even when other pipeline states disappear. */
export function compareMaterialVariants(
  before: MaterialVariantReport,
  after: MaterialVariantReport,
  budget?: VariantGrowthBudget,
) {
  const limits = captureLimits(budget, '/variantGrowthBudget', growthKeys)
  checkGroups(before, '/before')
  checkGroups(after, '/after')
  const shaders = new Set(before.groups.map(g => g.shaderKey)),
    pipelines = new Set(before.groups.map(pipeline))
  const next = new Set(after.groups.map(g => g.shaderKey)),
    states = new Set(after.groups.map(pipeline))
  const added = after.groups.filter(g => !pipelines.has(pipeline(g)))
  const removed = before.groups.filter(g => !states.has(pipeline(g)))
  const counts = {
    addedShaders: [...next].filter(key => !shaders.has(key)).length,
    addedPipelines: added.length,
  }
  enforceLimits(limits, '/variantGrowthBudget', counts, key => {
    const group = added.find(g => key === 'addedPipelines' || !shaders.has(g.shaderKey))!,
      site = group.sites[0]
    return (
      'Review ' +
      group.family +
      ' / ' +
      (site ? site.material + ' in ' + site.effect + ' ' + site.pointer : group.materials[0])
    )
  })
  const describe = (g: MaterialVariantGroup) => ({
    family: g.family,
    shaderKey: g.shaderKey,
    stateKey: g.stateKey,
    materials: [...g.materials],
    sites: g.sites.map(s => ({ ...s })),
  })
  return freeze({
    ...counts,
    removedShaders: [...shaders].filter(key => !next.has(key)).length,
    removedPipelines: removed.length,
    shaderGrowth: next.size - shaders.size,
    pipelineGrowth: states.size - pipelines.size,
    added: added.map(describe),
    removed: removed.map(describe),
  })
}

function catalog(projects: readonly VariantProject[]) {
  list(projects, '/projects')
  const rows = new Map<string, MaterialVariantReport>()
  for (const [i, project] of projects.entries()) {
    const path = child('/projects', i)
    record(project, path, ['id', 'variants'])
    id(project.id, path + '/id')
    check(!rows.has(project.id), path + '/id', 'duplicate project ' + project.id)
    const at = path + '/variants',
      report = project.variants
    checkGroups(report, at)
    list(report.dependencies, at + '/dependencies')
    let uses = 0
    const names = report.groups.map(group => new Set(group.materials))
    for (const [i, d] of report.dependencies.entries()) {
      const p = child(at + '/dependencies', i)
      record(d, p)
      check(Number.isSafeInteger(d.uses) && d.uses > 0, p + '/uses', 'expected a positive use count')
      uses += d.uses
      for (const key of ['assets', 'textures'] as const) {
        list(d[key], child(p, key))
        check(
          d[key].every(v => typeof v === 'string'),
          child(p, key),
          'expected resource ids',
        )
      }
      list(d.groups, p + '/groups')
      check(d.groups.length, p + '/groups', 'expected variant references')
      for (const [j, index] of d.groups.entries())
        check(
          Number.isSafeInteger(index) && names[index]?.has(d.material),
          child(p + '/groups', j),
          'unknown material in variant group',
        )
    }
    check(uses === report.uses, at + '/dependencies', 'dependency use counts do not match')
    list(report.parts, at + '/parts')
    for (const [i, edge] of report.parts.entries()) {
      const p = child(at + '/parts', i)
      record(edge, p)
      for (const field of ['parent', 'part', 'child'] as const) id(edge[field], child(p, field))
    }
    rows.set(project.id, project.variants)
  }
  return rows
}

/** Count references per compiled output and stateless burst width, even when
 * several roots share a nested part or several slots read the same texture. */
export function inspectVariantProjects(projects: readonly VariantProject[]) {
  const rows = catalog(projects)
  const shaders = new Set<string>(),
    pipelines = new Set<string>()
  const resources = new Map<
    string,
    { kind: VariantChange['kind']; id: string; projects: Set<string>; uses: number }
  >()
  let uses = 0
  for (const name of [...rows.keys()].sort()) {
    const report = rows.get(name)!
    function link(kind: VariantChange['kind'], id: string, count: number) {
      const key = JSON.stringify([kind, id])
      let row = resources.get(key)
      if (!row) resources.set(key, (row = { kind, id, projects: new Set(), uses: 0 }))
      row.projects.add(name)
      row.uses += count
    }
    uses += report.uses
    for (const group of report.groups) {
      shaders.add(group.shaderKey)
      pipelines.add(pipeline(group))
      for (const site of group.sites) {
        link('effect', site.effect, 1)
        if (site.mesh) link('mesh', site.mesh, 1)
      }
    }
    for (const dep of report.dependencies) {
      link('material', dep.material, dep.uses)
      for (const a of dep.assets) link('asset', a, dep.uses)
      for (const t of dep.textures) link('texture', t, dep.uses)
    }
  }
  const references = [...resources.keys()].sort().map(key => {
    const { kind, id, projects, uses } = resources.get(key)!
    return { kind, id, projects: [...projects], uses }
  })
  return freeze({ projects: rows.size, uses, shaders: shaders.size, pipelines: pipelines.size, references })
}

/** Resolve changes to concrete output pointers and transitive parents.
 * Project scope is applied before matching ids or following part edges. */
export function affectedMaterialVariants(
  projects: readonly VariantProject[],
  changes: readonly VariantChange[],
) {
  const rows = catalog(projects)
  list(changes, '/changes')
  const changed = new Map<string, Set<string>>()
  for (const [i, change] of changes.entries()) {
    const path = child('/changes', i)
    record(change, path, ['project', 'kind', 'id'])
    check(kinds.includes(change.kind), path + '/kind', 'unknown change kind')
    check(typeof change.id === 'string' && change.id.length > 0, path + '/id', 'expected a resource id')
    if (change.project !== undefined) check(rows.has(change.project), path + '/project', 'unknown project')
    const key = JSON.stringify([change.project, change.kind])
    if (!changed.has(key)) changed.set(key, new Set())
    changed.get(key)!.add(change.id)
  }
  const result = []
  for (const project of [...rows.keys()].sort()) {
    const report = rows.get(project)!
    const hit = (kind: VariantChange['kind'], id: string) =>
      changed.get(JSON.stringify([project, kind]))?.has(id) ||
      changed.get(JSON.stringify([null, kind]))?.has(id)
    const touched = new Map<number, Set<string>>()
    for (const d of report.dependencies) {
      if (
        !hit('material', d.material) &&
        !d.assets.some(a => hit('asset', a)) &&
        !d.textures.some(t => hit('texture', t))
      )
        continue
      for (const index of d.groups) {
        if (!touched.has(index)) touched.set(index, new Set())
        touched.get(index)!.add(d.material)
      }
    }
    const parents = new Map<string, Set<string>>()
    const effects = new Set<string>(),
      materials = new Set<string>(),
      shaders = new Set<string>(),
      pipelines = new Set<string>()
    for (const part of report.parts) {
      if (!parents.has(part.child)) parents.set(part.child, new Set())
      parents.get(part.child)!.add(part.parent)
      if (hit('effect', part.child)) effects.add(part.child)
      if (hit('effect', part.parent)) effects.add(part.parent)
    }
    const sites = [],
      groups = []
    for (const [index, group] of report.groups.entries()) {
      const affected = touched.get(index)
      const matched = group.sites.filter(
        s => affected?.has(s.material) || hit('effect', s.effect) || (s.mesh && hit('mesh', s.mesh)),
      )
      const ids = group.sites.length
        ? matched.map(s => s.material)
        : group.materials.filter(m => affected?.has(m))
      if (!ids.length) continue
      groups.push(index)
      for (const material of ids) materials.add(material)
      shaders.add(group.shaderKey)
      pipelines.add(pipeline(group))
      for (const site of matched) {
        sites.push({ ...site })
        effects.add(site.effect)
      }
    }
    for (const effect of effects) for (const parent of parents.get(effect) ?? []) effects.add(parent)
    if (effects.size || materials.size)
      result.push({
        project,
        effects: [...effects].sort(),
        materials: [...materials].sort(),
        shaders: shaders.size,
        pipelines: pipelines.size,
        groups,
        sites,
      })
  }
  return freeze(result)
}
