import { variantBudgetKeys, type MaterialVariantBudget } from '../device-contract.generated.ts'
import { materialStreamUsage } from '../compatibility.ts'
import type { MaterialProgramSpec } from '../types.ts'
import type { Output, Span } from '../model.ts'
import type { StatelessLayer } from '../stateless/plan.ts'
import type { MaterialVariantGroup, MaterialVariantUse } from '../variants.ts'
import { captureLimits, enforceLimits } from './limits.ts'

export { variantBudgetKeys, type MaterialVariantBudget } from '../device-contract.generated.ts'

export function captureVariantBudget(input?: MaterialVariantBudget) {
  return captureLimits(input, '/variantBudget', variantBudgetKeys)
}

/** Local to an effect. A shared child can have several parents and only one
 * compiled definition. Counts use one activation of each declared track. */
export interface MaterialVariantSite {
  readonly effect: string
  readonly layer: string
  readonly output: string
  readonly pointer: string
  readonly material: string
  readonly instances: number
  /** Width of the stateless draw. Different widths share the authored pointer. */
  readonly burstCount?: number
  readonly sorted: boolean
  readonly mesh?: string
  readonly selection?: 'attribute' | 'projectedSize'
}

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, ordered(Reflect.get(value, key))]),
  )
}

function launchSpan(span: Span, stream: number) {
  if (typeof span === 'number') return span
  return span[0] === span[1] ? span[0] : [...span, stream]
}

/** Only the launch and appearance constants emitted by stateless/nodes and
 * lifecycle/sprite belong to the key. The trigger origin, seed, play count,
 * live parameters, mesh id and texture-backed curves can all vary at runtime.
 * A batched shader also declares a fixed-length table of per-slot uniforms. */
export function statelessShader(
  layer: StatelessLayer,
  emitter: StatelessLayer['emitter'],
  o: Output,
  seekable: boolean,
  batchSlots?: number,
  mixedWidths = false,
) {
  const { count, stride, hz } = layer
  const { motion: m, lifetime, startColor, startColorSpace, startSize } = emitter.settings
  const gain = emitter.inputs?.gain
  const full = o.shape.kind !== 'sprite' || o.rotation || o.hinge || o.offset || o.atlas?.frame === 'random'
  const turn = o.shape.kind === 'stretched' && (o.rotation || o.hinge)
  const scale = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1]
  const size =
    typeof startSize === 'object' && !Array.isArray(startSize)
      ? [launchSpan(startSize.x, 1), launchSpan(startSize.y, 2), launchSpan(startSize.z, 3)]
      : Array(3).fill(launchSpan(startSize, 1))
  // Runtime draws remap instanceIndex through the layer's quality grant.
  // Seekable draws read it directly and evaluate the gain envelope here.
  return ordered([
    seekable ? 'seek' : batchSlots ? [mixedWidths ? 'batchWidths' : 'batch', batchSlots] : 'runtime',
    count,
    stride,
    hz,
    launchSpan(lifetime, 0),
    startColor,
    startColorSpace === 'srgb',
    size,
    m.speed,
    m.shape,
    m.sweep,
    full ? m.startRotation : m.startRotation[2],
    full ? m.angularVelocity : m.angularVelocity[2],
    seekable && typeof gain === 'object' && 'linear' in gain ? gain.linear : null,
    turn ? [m.rotation, m.gravity] : null,
    o.shape.kind === 'stretched' ? [o.shape.length, o.shape.speed] : null,
    full ? [o.offset, o.pivot, o.rotation, o.hinge] : null,
    full ? scale : scale.slice(0, 2),
    o.tint ?? [1, 1, 1],
    o.atlas,
    Array.isArray(o.gain) ? 'curve' : (o.gain ?? 1),
  ])
}

/** Named slots can change images independently. Intrinsic render resources
 * such as a lookup table are separate, even if a host chose the same id. */
export function resourceLayout(spec: MaterialProgramSpec) {
  const slots = spec.textures ?? {},
    names = Object.keys(slots).sort()
  const extra = spec.render.resources
  return {
    slots: names.map(name => {
      const { type, colorSpace, stage } = slots[name]
      return [name, type, colorSpace, stage]
    }),
    resources: extra.map(res => [res.kind, res.owner]).sort(),
    textures: names.length + extra.filter(res => res.kind === 'texture').length,
  }
}

export function declaredCost({ spec }: MaterialVariantUse, instances: number, sortedUses: number) {
  const r = spec.requirements
  return {
    instances,
    sortedUses,
    transparent: spec.render.blend !== 'opaque',
    coverage: spec.render.coverage,
    textures: resourceLayout(spec).textures,
    sceneInputs: Number(!!r.sceneColor) + Number(!!r.sceneDepth),
    meshStreamBytesPerVertex: materialStreamUsage(spec).stride,
    derivatives: !!r.usesFragmentDerivatives,
    lighting: r.lighting ?? null,
  }
}

export function libraryCost(
  groups: readonly MaterialVariantGroup[],
  counts: { materials: number; shaders: number; pipelines: number },
  budget: MaterialVariantBudget | undefined,
) {
  const caps = captureVariantBudget(budget)
  const byFamily = new Map<
    string,
    { shaders: Set<string>; materials: Set<string>; pipelines: number; uses: number }
  >()
  let shadersPerFamily = 0,
    pipelinesPerFamily = 0,
    texturesPerShader = 0,
    sceneInputsPerShader = 0
  let instances = 0,
    transparentUses = 0,
    transparentInstances = 0,
    sortedUses = 0
  for (const { family, shaderKey, materials, uses, cost } of groups) {
    let item = byFamily.get(family)
    if (!item)
      byFamily.set(family, (item = { shaders: new Set(), materials: new Set(), pipelines: 0, uses: 0 }))
    for (const id of materials) item.materials.add(id)
    item.shaders.add(shaderKey)
    item.pipelines++
    item.uses += uses
    shadersPerFamily = Math.max(shadersPerFamily, item.shaders.size)
    pipelinesPerFamily = Math.max(pipelinesPerFamily, item.pipelines)
    texturesPerShader = Math.max(texturesPerShader, cost.textures)
    sceneInputsPerShader = Math.max(sceneInputsPerShader, cost.sceneInputs)
    instances += cost.instances
    if (cost.transparent) {
      transparentUses += uses
      transparentInstances += cost.instances
    }
    sortedUses += cost.sortedUses
  }
  const families = Object.freeze(
    [...byFamily.keys()].sort().map(family => {
      const f = byFamily.get(family)!
      return Object.freeze({
        family,
        materials: f.materials.size,
        uses: f.uses,
        shaders: f.shaders.size,
        pipelines: f.pipelines,
      })
    }),
  )
  const costs = {
    shadersPerFamily,
    pipelinesPerFamily,
    texturesPerShader,
    sceneInputsPerShader,
    instances,
    transparentUses,
    transparentInstances,
    sortedUses,
    families,
  }
  enforceLimits(caps, '/variantBudget', { ...counts, ...costs }, key => {
    const group = groups.find(g => {
      switch (key) {
        case 'shadersPerFamily':
          return byFamily.get(g.family)!.shaders.size === shadersPerFamily
        case 'pipelinesPerFamily':
          return byFamily.get(g.family)!.pipelines === pipelinesPerFamily
        case 'texturesPerShader':
          return g.cost.textures === texturesPerShader
        case 'sceneInputsPerShader':
          return g.cost.sceneInputs === sceneInputsPerShader
        case 'transparentUses':
          return g.cost.transparent
        case 'transparentInstances':
          return g.cost.transparent && g.cost.instances > 0
        case 'sortedUses':
          return g.cost.sortedUses > 0
        default:
          return true
      }
    })!
    const site =
      key === 'sortedUses'
        ? group.sites.find(s => s.sorted)
        : key === 'transparentInstances'
          ? group.sites.find(s => s.instances > 0)
          : group.sites[0]
    return (
      'Review ' +
      group.family +
      ' / ' +
      (site ? site.material + ' in ' + site.effect + ' ' + site.pointer : group.materials[0])
    )
  })
  return costs
}
