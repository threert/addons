import { check, child } from '../../error.ts'
import { enforceLimits } from '../../analysis/limits.ts'
import type {
  MaterialShaderBudget,
  MaterialShaderCost,
  ShaderDraw,
  ShaderStageCost,
} from '../../analysis/shaders.ts'

export function peakValues() {
  return {
    pipelinesPerTarget: 0,
    wgslBytesPerStage: 0,
    texturesPerStage: 0,
    samplersPerStage: 0,
    bindingsPerStage: 0,
    storageBuffersPerStage: 0,
    textureReadsPerVertex: 0,
    textureReadsPerFragment: 0,
  }
}
type Peak = keyof ReturnType<typeof peakValues>
export function stagePeaks(stage: ShaderStageCost, peak: (key: Peak, value: number) => void) {
  peak('wgslBytesPerStage', stage.bytes)
  peak('bindingsPerStage', stage.bindings)
  peak('texturesPerStage', stage.textures)
  peak('samplersPerStage', stage.samplers)
  peak('storageBuffersPerStage', stage.storageBuffers)
  peak(stage.stage === 'vertex' ? 'textureReadsPerVertex' : 'textureReadsPerFragment', stage.textureReads)
}

// Use the native stage and pipeline indices from this prewarm. A library
// material can span multiple meshes, detached play slots and target formats.
function materialRow(material: string | null, lobes: number) {
  const pipelines = new Set<number>(),
    modules = new Set<number>(),
    targetIndices: number[] = []
  const values = {
    ...peakValues(),
    lobes,
    draws: 0,
    drawsPerTarget: 0,
    transparentDraws: 0,
    modules: 0,
    pipelines: 0,
    wgslBytes: 0,
  }
  const current = new Set<number>()
  let draws = 0
  function add(
    index: number,
    draw: ShaderDraw,
    link: { vertex: number; fragment: number },
    stages: readonly ShaderStageCost[],
  ) {
    if (targetIndices.at(-1) !== index) {
      targetIndices.push(index)
      draws = 0
      current.clear()
    }
    current.add(draw.pipeline)
    values.draws++
    values.transparentDraws += Number(draw.transparent)
    values.drawsPerTarget = Math.max(values.drawsPerTarget, ++draws)
    values.pipelinesPerTarget = Math.max(values.pipelinesPerTarget, current.size)
    if (pipelines.has(draw.pipeline)) return
    pipelines.add(draw.pipeline)
    values.pipelines++
    for (const id of [link.vertex, link.fragment])
      if (!modules.has(id)) {
        const stage = stages[id]
        modules.add(id)
        values.modules++
        values.wgslBytes += stage.bytes
        stagePeaks(stage, (key, n) => {
          values[key] = Math.max(values[key], n)
        })
      }
  }
  function report(): MaterialShaderCost {
    return { ...values, material, targetIndices: [...targetIndices], pipelineIndices: [...pipelines] }
  }
  return { add, values, report }
}

export function materialCosts(
  budget: MaterialShaderBudget | undefined,
  stages: readonly ShaderStageCost[],
  links: readonly { vertex: number; fragment: number }[],
  programs?: ReadonlyMap<string, { readonly lobeCount?: number }>,
) {
  const rows = new Map<string | null, ReturnType<typeof materialRow>>()
  function add(index: number, draws: readonly ShaderDraw[]) {
    const touched = new Set<string | null>()
    for (const draw of draws) {
      const id = draw.material ?? null
      let row = rows.get(id)
      if (!row) rows.set(id, (row = materialRow(id, id ? (programs?.get(id)?.lobeCount ?? 0) : 0)))
      row.add(index, draw, links[draw.pipeline], stages)
      touched.add(id)
    }
    if (!budget) return
    for (const id of touched) {
      const { values } = rows.get(id)!
      const site = () => `Review ${id ?? 'unlinked draws'} at /prewarm/targets/${index}`
      enforceLimits(budget.each, '/materialBudget/each', values, site)
      if (id && budget.materials && Object.hasOwn(budget.materials, id)) {
        enforceLimits(budget.materials[id], child('/materialBudget/materials', id), values, site)
      }
    }
  }
  function finish() {
    for (const key of Object.keys(budget?.materials ?? {}))
      check(
        rows.has(key),
        child('/materialBudget/materials', key),
        'no compiled draws for this material in the selected tier',
      )
    return Array.from(rows.values(), row => row.report())
  }
  return { add, finish }
}
