import { type VariantProfile } from '../device-contract.generated.ts'
import { checkLayerNames, checkLayerReferences, retainLayers } from './retain-layers.ts'
import { compileLibrary } from '../compiler.ts'
import { check, child, EffectError, fail } from '../error.ts'
import { checkedCapabilities, executionLimitKeys, type ExecutionCapabilities } from '../execution/index.ts'
import { freeze, id, record, snapshot, type Dict } from '../source.ts'
import type { EffectProgram, Resources } from '../types.ts'
import { captureLimits } from './limits.ts'
import {
  shaderBudgetKeys,
  captureMaterialBudget,
  materialShaderBudgetKeys,
  type MaterialShaderBudget,
  type ShaderBudget,
} from './shaders.ts'
import { variantBudgetKeys, type MaterialVariantBudget } from './variants.ts'

export type { VariantTier, VariantProfile } from '../device-contract.generated.ts'

const path = '/variantProfile'
const limits = ['webgpu', 'compute', ...executionLimitKeys] as const
function name(value: unknown, at: string): asserts value is string {
  id(value, at)
  check(!Object.hasOwn(Object.prototype, value), at, 'reserved identifier')
}

/** Validate every tier, including those not selected by the current device. */
export function captureVariantProfile(input?: VariantProfile): VariantProfile | undefined {
  if (input === undefined) return
  const profile = snapshot({ variantProfile: input }).variantProfile as VariantProfile
  record(profile, path, ['entries', 'tiers', 'tier'])
  const { entries, tiers, tier } = profile
  check(entries !== undefined || tiers !== undefined, path, 'expected entry effects or device tiers')
  if (entries !== undefined) {
    const at = path + '/entries'
    check(Array.isArray(entries) && entries.length > 0, at, 'expected one or more entry effects')
    const seen = new Set<string>()
    for (const [i, key] of entries.entries()) {
      name(key, child(at, i))
      check(!seen.has(key), child(at, i), 'duplicate entry effect ' + key)
      seen.add(key)
    }
  }
  const seen = new Set<string>()
  if (tiers !== undefined) {
    check(Array.isArray(tiers) && tiers.length > 0, path + '/tiers', 'expected one or more device tiers')
    for (const [i, item] of tiers.entries()) {
      const at = child(path + '/tiers', i)
      record(item, at, [
        'id',
        'requires',
        'materials',
        'keepLayers',
        'variantBudget',
        'shaderBudget',
        'materialBudget',
      ])
      name(item.id, at + '/id')
      check(!seen.has(item.id), at + '/id', 'duplicate device tier ' + item.id)
      seen.add(item.id)
      if (item.requires !== undefined) {
        record(item.requires, at + '/requires', limits)
        for (const [key, limit] of Object.entries(item.requires)) {
          const p = child(at + '/requires', key)
          if (key === 'compute' || key === 'webgpu')
            check(typeof limit === 'boolean', p, 'expected a boolean')
          else
            check(
              typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0,
              p,
              'expected a nonnegative device limit',
            )
        }
      }
      if (item.keepLayers !== undefined) checkLayerNames(item.keepLayers, at + '/keepLayers')
      if (item.materials !== undefined) {
        record(item.materials, at + '/materials')
        for (const [source, target] of Object.entries(item.materials)) {
          const p = child(at + '/materials', source)
          name(source, p)
          name(target, p)
          check(
            !Object.hasOwn(item.materials, target),
            p,
            'expected a final material id without a cycle or chained substitution',
          )
        }
      }
      captureLimits(
        item.variantBudget as MaterialVariantBudget | undefined,
        at + '/variantBudget',
        variantBudgetKeys,
      )
      captureMaterialBudget(item.materialBudget as MaterialShaderBudget | undefined, at + '/materialBudget')
      captureLimits(item.shaderBudget as ShaderBudget | undefined, at + '/shaderBudget', shaderBudgetKeys)
    }
  }
  if (tier !== undefined) {
    name(tier, path + '/tier')
    check(seen.has(tier), path + '/tier', 'unknown device tier ' + tier)
  }
  return freeze(profile)
}

function select(profile: VariantProfile, capabilities?: Partial<ExecutionCapabilities>) {
  if (capabilities !== undefined) record(capabilities, '/capabilities', limits)
  let available: ReturnType<typeof checkedCapabilities>
  try {
    available = checkedCapabilities(capabilities)
  } catch (error) {
    fail('/capabilities', error instanceof Error ? error.message : 'invalid device limits')
  }
  check(available.webgpu, path + '/device', 'WebGPU is required for material profiles')
  const tiers = profile.tiers ?? []
  const checks = tiers.map(tier => {
    const missing: { key: string; required: number | boolean; available: number | boolean }[] = []
    for (const key of limits) {
      const required = tier.requires?.[key]
      if (required !== undefined && Number(available[key]) < Number(required))
        missing.push({ key, required, available: available[key] })
    }
    return { id: tier.id, missing }
  })
  const candidates = checks.filter(item => !profile.tier || item.id === profile.tier)
  const selected = candidates.find(item => !item.missing.length)
  if (tiers.length && !selected) {
    const reason = candidates
      .flatMap(({ id, missing }) =>
        missing.map(m => id + ' requires ' + m.key + ' >= ' + m.required + ', available ' + m.available),
      )
      .join('. ')
    fail(path + (profile.tier ? '/tier' : '/tiers'), reason)
  }
  return { checks, tier: tiers.find(item => item.id === selected?.id) }
}

/** Project reachable documents before loading resources. Only the local
 * snapshot is rewritten. The compiler validates every retained definition. */
export function prepareVariantBuild(
  definitions: readonly unknown[],
  profile: VariantProfile,
  capabilities?: Partial<ExecutionCapabilities>,
  target?: string,
) {
  const config = captureVariantProfile(profile)
  check(config, path, 'expected a variant profile')
  const { tier, checks } = select(config, capabilities)
  check(Array.isArray(definitions) && definitions.length, '/effects', 'expected a nonempty effect list')
  const documents = new Map<string, Dict>()
  for (const [i, input] of definitions.entries()) {
    const at = child('/effects', i)
    let doc: Dict
    try {
      doc = snapshot(input)
    } catch (error) {
      if (error instanceof EffectError) fail(at + error.pointer, error.expected)
      throw error
    }
    name(doc.id, at + '/id')
    check(!documents.has(doc.id), at + '/id', 'duplicate effect ' + doc.id)
    documents.set(doc.id, doc)
  }
  for (const [i, item] of (config.tiers ?? []).entries())
    if (item.keepLayers)
      checkLayerReferences(documents, item.keepLayers, child(path + '/tiers', i) + '/keepLayers')
  const removedLayers: Record<string, string[]> = {},
    requiredLayers: Record<string, string[]> = {}
  const roots = config.entries ?? [...documents.keys()]
  for (const [i, key] of roots.entries())
    check(documents.has(key), child(path + '/entries', i), 'unknown effect ' + key)
  if (target !== undefined)
    check(roots.includes(target), '/target', 'effect ' + target + ' is not an entry in this profile')
  const entries = target === undefined ? [...roots] : [target]
  const retained = new Set<string>(),
    active = new Set<string>(),
    materials = new Set<string>(),
    meshes = new Set<string>()
  const substitutions: { effect: string; pointer: string; from: string; to: string }[] = []
  function visit(key: string, at: string) {
    const doc = documents.get(key),
      base = child('/effects', key)
    check(doc, at, 'unknown effect ' + key)
    check(!active.has(key), at, 'cyclic effect reference ' + key)
    if (retained.has(key)) return
    retained.add(key)
    active.add(key)
    const keep = tier?.keepLayers?.[key]
    if (keep) {
      const { removed, required } = retainLayers(doc, base, keep)
      if (removed.length) removedLayers[key] = removed
      if (required.length) requiredLayers[key] = required
    }
    function link(output: unknown, pointer: string) {
      record(output, base + pointer)
      const original = output.material
      name(original, base + pointer + '/material')
      const replacement =
        tier?.materials && Object.hasOwn(tier.materials, original) ? tier.materials[original] : undefined
      if (replacement !== undefined) {
        substitutions.push({ effect: key, pointer: pointer + '/material', from: original, to: replacement })
        output.material = replacement
      }
      materials.add(replacement ?? original)
      if (output.shape !== undefined) {
        record(output.shape, base + pointer + '/shape')
        if (output.shape.kind === 'mesh') {
          name(output.shape.mesh, base + pointer + '/shape/mesh')
          meshes.add(output.shape.mesh)
        }
      }
    }
    if (doc.layers !== undefined) {
      record(doc.layers, base + '/layers')
      for (const [layer, value] of Object.entries(doc.layers)) {
        const pointer = child('/layers', layer)
        record(value, base + pointer)
        const p = pointer + '/settings',
          settings = value.settings
        if (value.type === 'ribbon' && settings !== undefined) link(settings, p)
        if (value.type !== 'emitter') continue
        record(settings, base + p)
        link(settings.output, p + '/output')
        if (settings.outputs !== undefined) {
          record(settings.outputs, base + p + '/outputs')
          for (const [id, output] of Object.entries(settings.outputs)) link(output, child(p + '/outputs', id))
        }
      }
    }
    if (doc.parts !== undefined) {
      record(doc.parts, base + '/parts')
      for (const [part, value] of Object.entries(doc.parts)) {
        const p = child(base + '/parts', part)
        record(value, p)
        name(value.effect, p + '/effect')
        visit(value.effect, p + '/effect')
      }
    }
    active.delete(key)
  }
  for (const [i, key] of entries.entries()) visit(key, child(path + '/entries', i))
  const effects = [...retained]
  return freeze({
    entries,
    effects,
    materials: [...materials].sort(),
    meshes: [...meshes].sort(),
    ...(tier?.keepLayers && { removedLayers, requiredLayers }),
    droppedEffects: [...documents.keys()].filter(id => !retained.has(id)).sort(),
    definitions: effects.map(id => documents.get(id)!),
    substitutions,
    tier: tier?.id ?? null,
    checks,
    ...(tier?.materialBudget && { materialBudget: tier.materialBudget }),
    ...(tier?.variantBudget && { variantBudget: tier.variantBudget }),
    ...(tier?.shaderBudget && { shaderBudget: tier.shaderBudget }),
  })
}
export type VariantBuild = ReturnType<typeof prepareVariantBuild>

export function compileVariantBuild(
  build: VariantBuild,
  registry: Resources,
): ReadonlyMap<string, EffectProgram> {
  for (const { from, to } of build.substitutions)
    if (!registry.materials.has(to)) {
      const row = build.checks.findIndex(t => t.id === build.tier)
      fail(child(path + '/tiers/' + row + '/materials', from), 'replacement material ' + to + ' is missing')
    }
  const all = compileLibrary(build.definitions, registry)
  return new Map(build.entries.map(entry => [entry, all.get(entry)!]))
}

export function variantBuildReport(build: VariantBuild, availableMaterialIds?: Iterable<string>) {
  const { definitions, droppedEffects, removedLayers, ...retained } = build
  const omitted = new Set(availableMaterialIds)
  for (const key of build.materials) omitted.delete(key)
  return freeze({
    ...retained,
    pruned: {
      effects: droppedEffects,
      ...(removedLayers && { layers: removedLayers }),
      materials: [...omitted].sort(),
    },
  })
}

function intersect<K extends string>(
  keys: readonly K[],
  a?: Partial<Record<K, number>>,
  b?: Partial<Record<K, number>>,
) {
  if (!a || !b) return a ?? b
  const result: Partial<Record<K, number>> = {}
  for (const key of keys) {
    const x = a[key],
      y = b[key]
    if (x !== undefined || y !== undefined)
      result[key] = x === undefined ? y : y === undefined ? x : Math.min(x, y)
  }
  return Object.freeze(result)
}

function intersectMaterials(
  a?: MaterialShaderBudget,
  b?: MaterialShaderBudget,
): MaterialShaderBudget | undefined {
  if (!a || !b) return a ?? b
  const each = intersect(materialShaderBudgetKeys, a.each, b.each)
  const keys = new Set([...Object.keys(a.materials ?? {}), ...Object.keys(b.materials ?? {})])
  const materials = Object.fromEntries(
    [...keys].map(id => [id, intersect(materialShaderBudgetKeys, a.materials?.[id], b.materials?.[id])!]),
  )
  return freeze({ ...(each && { each }), ...(keys.size && { materials }) })
}

/** Per-tier ceilings can only tighten the budget selected by the host. */
export function variantBudgets(
  build?: VariantBuild,
  variantBudget?: MaterialVariantBudget,
  shaderBudget?: ShaderBudget,
  materialBudget?: MaterialShaderBudget,
) {
  const perMaterial = intersectMaterials(build?.materialBudget, captureMaterialBudget(materialBudget))
  return {
    ...(perMaterial && { materialBudget: perMaterial }),
    variantBudget: intersect(
      variantBudgetKeys,
      build?.variantBudget,
      captureLimits(variantBudget, '/variantBudget', variantBudgetKeys),
    ),
    shaderBudget: intersect(
      shaderBudgetKeys,
      build?.shaderBudget,
      captureLimits(shaderBudget, '/shaderBudget', shaderBudgetKeys),
    ),
  }
}
