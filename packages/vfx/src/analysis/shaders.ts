import {
  type ShaderBudget,
  materialShaderBudgetKeys,
  type MaterialShaderLimits,
  type MaterialShaderBudget,
} from '../device-contract.generated.ts'
import { check, child } from '../error.ts'
import { freeze, id, record } from '../source.ts'
import { captureLimits, enforceLimits } from './limits.ts'

/** Static call and declaration sites in the actual submitted stage source.
 * Loops, branches and texture filtering affect the work done at runtime. */
export interface ShaderStageCost {
  readonly stage: 'vertex' | 'fragment'
  readonly bytes: number
  readonly bindings: number
  readonly textures: number
  readonly samplers: number
  readonly uniforms: number
  readonly storageBuffers: number
  readonly textureSamples: number
  readonly textureLoads: number
  readonly textureGathers: number
  readonly textureReads: number
  readonly derivatives: number
  readonly discards: number
  readonly loops: number
  readonly branches: number
}
export interface ShaderDraw {
  readonly object: string
  readonly material?: string
  readonly pipeline: number
  readonly transparent: boolean
  /** A single resident view is traceable even when several layers use this material. */
  readonly source?: { readonly effect: string; readonly layer: string; readonly output: string }
}
export interface ShaderTargetCost {
  readonly kind: 'canvas' | 'target'
  readonly width: number
  readonly height: number
  readonly samples: number
  readonly colorFormats: readonly string[]
  readonly depthStencilFormat: string | null
  readonly pipelines: number
  readonly modules: number
  readonly wgslBytes: number
  readonly draws: readonly ShaderDraw[]
  /** Meshes omitted by the host camera or render configuration. */
  readonly uncompiled: number
}

export {
  shaderBudgetKeys,
  type ShaderBudget,
  materialShaderBudgetKeys,
  type MaterialShaderLimits,
  type MaterialShaderBudget,
} from '../device-contract.generated.ts'

export interface MaterialShaderCost extends Readonly<Required<MaterialShaderLimits>> {
  /** Draws without a library material id are grouped under null. */
  readonly material: string | null
  readonly targetIndices: readonly number[]
  readonly pipelineIndices: readonly number[]
}

/** A material can tighten the per-family ceiling after profile substitution.
 * Pass a captured budget. Zero disallows programs that declare layered lobes. */
export function materialLobeLimit(budget: MaterialShaderBudget | undefined, id: string) {
  const all = budget?.each?.lobes
  const entry =
    budget?.materials && Object.hasOwn(budget.materials, id) ? budget.materials[id].lobes : undefined
  if (entry !== undefined && (all === undefined || entry < all))
    return { limit: entry, pointer: child('/materialBudget/materials', id) + '/lobes' }
  if (all !== undefined) return { limit: all, pointer: '/materialBudget/each/lobes' }
}

/** Freeze budgets before asynchronous loading can observe caller mutations. */
export function captureMaterialBudget(
  input?: MaterialShaderBudget,
  path = '/materialBudget',
): MaterialShaderBudget | undefined {
  if (input === undefined) return
  function plain(value: unknown, at: string, keys?: readonly string[]) {
    record(value, at, keys)
    const prototype = Object.getPrototypeOf(value)
    check(prototype === null || prototype === Object.prototype, at, 'expected a plain object')
  }
  plain(input, path, ['each', 'materials'])
  const each = captureLimits(input.each, path + '/each', materialShaderBudgetKeys)
  if (input.materials === undefined) return Object.freeze({ ...(each && { each }) })
  const at = path + '/materials'
  plain(input.materials, at)
  const materials = Object.fromEntries(
    Object.entries(input.materials).map(([name, limits]) => {
      const location = child(at, name)
      id(name, location)
      check(!Object.hasOwn(Object.prototype, name), location, 'reserved material name')
      const captured = captureLimits(limits, location, materialShaderBudgetKeys)
      check(captured, location, 'expected material limits')
      return [name, captured]
    }),
  )
  return Object.freeze({ ...(each && { each }), materials: Object.freeze(materials) })
}

export interface ShaderCostReport extends Readonly<Required<ShaderBudget>> {
  readonly version: 1
  /** Distinct stages are counted once for each material that uses them. */
  readonly materials: readonly MaterialShaderCost[]
  readonly stages: readonly ShaderStageCost[]
  /** Each target draw indexes one pipeline link. Each link indexes two stages. */
  readonly links: readonly { readonly vertex: number; readonly fragment: number }[]
  readonly targets: readonly ShaderTargetCost[]
}

/** Host estimates, per instance of one target draw, including any overlap.
 * Submit a zero row for a masked draw to avoid silently skipping a batch. */
export interface ShaderWorkload {
  readonly vertices: number
  readonly coveredPixels: number
  readonly instances?: number
}
const workKeys = [
  'vertices',
  'coveredPixels',
  'transparentPixels',
  'coverageSamples',
  'vertexReads',
  'fragmentReads',
] as const
export type ShaderWorkloadBudget = Readonly<Partial<Record<(typeof workKeys)[number], number>>>
function count(value: unknown, path: string) {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    path,
    'expected a nonnegative safe integer',
  )
  return value
}

/** Scale measured static texture-read sites by explicit host workload inputs.
 * The estimate assumes one execution per site per vertex or covered pixel.
 * Sample count multiplies raster coverage only. No scene or device is read. */
export function estimateShaderWorkload(
  report: ShaderCostReport,
  target: number,
  loads: readonly ShaderWorkload[],
  budget?: ShaderWorkloadBudget,
) {
  const limits = captureLimits(budget, '/workloadBudget', workKeys)
  const at = '/workload'
  check(
    report?.version === 1 &&
      Array.isArray(report.targets) &&
      Array.isArray(report.stages) &&
      Array.isArray(report.links),
    at + '/report',
    'expected a shader cost report',
  )
  const view: ShaderTargetCost = report.targets[count(target, at + '/target')]
  check(view && Array.isArray(view.draws), at + '/target', 'expected a measured target index')
  check(view.uncompiled === 0, at + '/target', 'cannot estimate a target with uncompiled meshes')
  check(
    Array.isArray(loads) && loads.length === view.draws.length,
    at + '/draws',
    'supply one workload row per target draw',
  )
  const area = count(count(view.width, at + '/target') * count(view.height, at + '/target'), at + '/target')
  check(area > 0 && count(view.samples, at + '/target') > 0, at + '/target', 'expected a nonempty target')
  const totals = {
    vertices: 0,
    coveredPixels: 0,
    transparentPixels: 0,
    coverageSamples: 0,
    vertexReads: 0,
    fragmentReads: 0,
  }
  const draws = Array.from(view.draws, (draw: ShaderDraw, index: number) => {
    const path = child(at + '/draws', index),
      load = loads[index]
    record(load, path, ['instances', 'vertices', 'coveredPixels'])
    const copies = load.instances === undefined ? 1 : count(load.instances, path + '/instances')
    const vertices = count(load.vertices, path + '/vertices') * copies
    const coveredPixels = count(load.coveredPixels, path + '/coveredPixels') * copies
    check(
      draw &&
        typeof draw.object === 'string' &&
        typeof draw.transparent === 'boolean' &&
        (draw.material === undefined || typeof draw.material === 'string'),
      path,
      'invalid draw metadata',
    )
    const link = report.links[count(draw.pipeline, path)],
      vs = report.stages[link?.vertex],
      fs = report.stages[link?.fragment]
    check(vs?.stage === 'vertex' && fs?.stage === 'fragment', path, 'draw is missing a measured shader stage')
    const work = {
      vertices,
      coveredPixels,
      transparentPixels: draw.transparent ? coveredPixels : 0,
      coverageSamples: coveredPixels * view.samples,
      vertexReads: vertices * count(vs.textureReads, path),
      fragmentReads: coveredPixels * count(fs.textureReads, path),
    }
    for (const key of workKeys) totals[key] = count(totals[key] + work[key], path)
    return {
      ...work,
      ...(draw.material !== undefined && { material: draw.material }),
      object: draw.object,
      pipeline: draw.pipeline,
    }
  })
  enforceLimits(limits, '/workloadBudget', totals, key => {
    const peak = draws.reduce((a, b) => (a[key] >= b[key] ? a : b))
    return 'Review target ' + target + ' / ' + (peak.material ?? peak.object)
  })
  return freeze({ ...totals, target, transparentLayers: totals.transparentPixels / area, draws })
}
