import type { EffectProgram } from '../types.ts'
import type { MaterialShaderCost } from './shaders.ts'
import { check, child } from '../error.ts'
import { record, freeze, id, snapshot } from '../source.ts'
import { activePopulation } from '../execution/concurrency.ts'
import { planLibraryExecution, type ExecutionOptions } from '../execution/index.ts'
import { outputsOf } from '../renderers/index.ts'

const counters = ['vertices', 'fragments', 'overdraw', 'textureReads'] as const
type Counter = (typeof counters)[number]
type StageReads = Pick<MaterialShaderCost, 'textureReadsPerVertex' | 'textureReadsPerFragment'>
export interface ParticleWorkload {
  readonly width: number
  readonly height: number
  readonly plays: Readonly<Record<string, number>>
  readonly pixelsPerParticle: number
  readonly pixelsByMaterial?: Readonly<Record<string, number>>
  readonly shaderReads?: Readonly<Record<string, StageReads>>
  readonly budget?: Readonly<Partial<Record<Counter, number>>>
}
export interface MaterialWork {
  readonly material: string
  readonly source: 'declared' | 'prewarm' | 'unknown'
  readonly instances: number
  readonly vertices: number
  readonly fragments: number
  readonly overdraw: number
  readonly vertexReads: number | null
  readonly fragmentReads: number | null
}
export interface WorkloadProjection {
  readonly plays: number
  readonly views: number
  readonly materials: readonly MaterialWork[]
  readonly vertices: number
  readonly fragments: number
  readonly overdraw: number
  readonly textureReads: number | null
  readonly fits: boolean
  readonly violations: readonly { counter: Counter; limit: number; value: number | null }[]
}

/** Aggregate peak static shader sites across prewarmed targets of the same variants. */
export function prewarmReadCounts(rows: readonly (StageReads & { readonly material: string | null })[]) {
  const result: Record<string, StageReads> = Object.create(null)
  for (const { material, textureReadsPerVertex, textureReadsPerFragment } of rows) {
    if (material === null) continue
    const prior = result[material]
    result[material] = {
      textureReadsPerVertex: Math.max(prior?.textureReadsPerVertex ?? 0, textureReadsPerVertex),
      textureReadsPerFragment: Math.max(prior?.textureReadsPerFragment ?? 0, textureReadsPerFragment),
    }
  }
  return freeze(result)
}
const root = '/workload'
function positive(n: number, at: string) {
  check(Number.isSafeInteger(n) && n > 0, at, 'expected a positive integer')
}
function area(n: number, at: string) {
  check(
    Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER,
    at,
    'expected a nonnegative finite value within the safe numeric range',
  )
  return n
}
function validate(input: ParticleWorkload) {
  const data = snapshot({ workload: input }).workload as ParticleWorkload
  record(data, root, [
    'width',
    'height',
    'plays',
    'pixelsPerParticle',
    'pixelsByMaterial',
    'shaderReads',
    'budget',
  ])
  positive(data.width, root + '/width')
  positive(data.height, root + '/height')
  area(data.pixelsPerParticle, root + '/pixelsPerParticle')
  record(data.plays, root + '/plays')
  check(Object.keys(data.plays).length, root + '/plays', 'expected one or more playing effects')
  for (const key of ['plays', 'pixelsByMaterial', 'shaderReads'] as const) {
    const map = data[key]
    if (map === undefined) continue
    record(map, root + '/' + key)
    for (const name of Object.keys(map)) {
      const at = child(root + '/' + key, name)
      id(name, at)
      check(!Object.hasOwn(Object.prototype, name), at, 'reserved identifier')
      if (key === 'plays') positive(data.plays[name], at)
      else if (key === 'pixelsByMaterial') area(data.pixelsByMaterial![name], at)
      else {
        const reads = data.shaderReads![name]
        const stageKeys = ['textureReadsPerVertex', 'textureReadsPerFragment'] as const
        record(reads, at, stageKeys)
        for (const k of stageKeys)
          check(
            Number.isSafeInteger(reads[k]) && reads[k] >= 0,
            child(at, k),
            'expected a nonnegative integer',
          )
      }
    }
  }
  if (data.budget !== undefined) {
    record(data.budget, root + '/budget', counters)
    for (const [key, value] of Object.entries(data.budget)) area(value, child(root + '/budget', key))
  }
  return data
}

function executionOptions(options: ExecutionOptions, plays: number) {
  const maxPlays = options.maxPlays ?? plays
  check(maxPlays >= plays, '/maxPlays', 'lower than the total requested concurrent plays')
  const pool = options.pool
  if (!pool) return { ...options, maxPlays }
  const concurrency = pool.concurrency ?? { expectedPlays: plays }
  check(
    concurrency.expectedPlays === plays,
    '/pool/concurrency/expectedPlays',
    'must match total workload plays',
  )
  return { ...options, maxPlays, pool: { ...pool, concurrency } }
}

type Accumulator = {
  vertices: number
  fragments: number
  instances: number
  reads?: StageReads
  source: MaterialWork['source']
}

/** Batching reduces submissions but does not reduce the number of fragments.
 * Use the same active population as the execution planner and count each visible output. */
export function planParticleWorkload(
  programs: readonly EffectProgram[],
  input: ParticleWorkload,
  options: ExecutionOptions = {},
) {
  const workload = validate(input)
  const entries = new Map(programs.map(p => [p.definition.id, p]))
  let plays = 0
  for (const [name, n] of Object.entries(workload.plays)) {
    check(entries.has(name), child(root + '/plays', name), 'not a selected entry effect')
    plays += n
  }
  positive(plays, root + '/plays')
  const model = executionOptions(options, plays)
  const execution = planLibraryExecution(programs, model)
  const views = model.views ?? 1
  positive(views, '/views')
  const pixels = area(workload.width * workload.height * views, root)
  const byMaterial = new Map<string, Accumulator>()
  for (const [name, copies] of Object.entries(workload.plays)) {
    const program = entries.get(name)!
    const plans = execution.roots.get(program)!
    function visit(p: EffectProgram, prefix: string) {
      for (const [key, layer] of Object.entries(p.layers)) {
        if (layer.type !== 'emitter') continue
        const outputs = plans[prefix + key].outputs
        const population = activePopulation(p, key, layer) * copies
        if (!population) continue
        for (const [outputId, output] of outputsOf(layer.settings)) {
          const plan = outputs[outputId]
          if (output.visible === false || !plan) continue
          const material = output.material
          let row = byMaterial.get(material)
          if (!row) {
            const declared = p.materialPlan?.specs[material]?.requirements.sampling
            const measured = workload.shaderReads?.[material]
            const reads =
              measured ??
              (declared && {
                textureReadsPerVertex: declared.vertex,
                textureReadsPerFragment: declared.fragment + declared.sceneColor + declared.sceneDepth,
              })
            row = {
              vertices: 0,
              fragments: 0,
              instances: 0,
              reads,
              source: measured ? 'prewarm' : declared ? 'declared' : 'unknown',
            }
            byMaterial.set(material, row)
          }
          const areaPerInstance = workload.pixelsByMaterial?.[material] ?? workload.pixelsPerParticle
          row.instances += population
          row.vertices += population * plan.cost.vertices * views
          row.fragments += population * areaPerInstance * views
        }
      }
      for (const part of Object.values(p.parts)) visit(part.program, prefix + part.key + '/')
    }
    visit(program, '')
  }
  const materials: MaterialWork[] = []
  let vertices = 0,
    fragments = 0,
    textureReads: number | null = 0
  for (const [material, row] of byMaterial) {
    const { instances, source, reads } = row
    const v = Math.ceil(row.vertices),
      f = Math.ceil(row.fragments)
    const vertexReads = reads ? v * reads.textureReadsPerVertex : null
    const fragmentReads = reads ? f * reads.textureReadsPerFragment : null
    vertices = area(vertices + v, root)
    fragments = area(fragments + f, root)
    textureReads =
      textureReads === null || vertexReads === null || fragmentReads === null
        ? null
        : area(textureReads + vertexReads + fragmentReads, root)
    materials.push({
      material,
      source,
      instances,
      vertices: v,
      fragments: f,
      overdraw: f / pixels,
      vertexReads,
      fragmentReads,
    })
  }
  const totals = { vertices, fragments, textureReads, overdraw: fragments / pixels }
  const violations = counters.flatMap(counter => {
    const limit = workload.budget?.[counter],
      value = totals[counter]
    return limit !== undefined && (value === null || value > limit) ? [{ counter, limit, value }] : []
  })
  const projection: WorkloadProjection = freeze({
    ...totals,
    plays,
    views,
    materials,
    violations,
    fits: !violations.length,
  })
  return { projection, execution, model }
}
