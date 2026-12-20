import { check, child } from '../../error.ts'
import { freeze } from '../../source.ts'
import { captureLimits, enforceLimits } from '../../analysis/limits.ts'
import {
  shaderBudgetKeys,
  type MaterialShaderBudget,
  type ShaderBudget,
  type ShaderCostReport,
  type ShaderDraw,
  type ShaderStageCost,
  type ShaderTargetCost,
} from '../../analysis/shaders.ts'
import type { assertCompiled, CompiledStage } from '../compile-status.ts'
import { linkedMaterialId } from '../material-view.ts'
import { inspectWgsl } from './wgsl.ts'
import { materialCosts, peakValues, stagePeaks } from './materials.ts'

export function captureShaderBudget(input?: ShaderBudget) {
  return captureLimits(input, '/shaderBudget', shaderBudgetKeys)
}

/** A collector lives only for this detached prewarm. Pipeline and stage
 * identities are consumed here. Only scalar data escapes in the report. */
export function shaderMeasurements(
  budget: ShaderBudget | undefined,
  materialBudget?: MaterialShaderBudget,
  programs?: ReadonlyMap<string, { readonly lobeCount?: number }>,
) {
  const moduleIds = new Map<CompiledStage, number>(),
    pipelineIds = new Map<object, number>()
  const stages: ShaderStageCost[] = [],
    links: { vertex: number; fragment: number }[] = [],
    targets: ShaderTargetCost[] = []
  const peaks = peakValues(),
    materials = materialCosts(materialBudget, stages, links, programs)
  type Peak = keyof typeof peaks
  const causes: Partial<Record<Peak, string>> = {}
  let bytes = 0
  function peak(key: Peak, value: number, where: string) {
    if (value > peaks[key]) {
      peaks[key] = value
      causes[key] = where
    }
  }
  function module(source: CompiledStage, where: string) {
    const known = moduleIds.get(source)
    if (known !== undefined) return known
    const id = stages.length,
      stage = inspectWgsl(source.stage, source.code)
    moduleIds.set(source, id)
    stages.push(stage)
    bytes += stage.bytes
    const at = where + ' ' + stage.stage
    stagePeaks(stage, (key, value) => peak(key, value, at))
    return id
  }
  function add(result: ReturnType<typeof assertCompiled>, meshes: number) {
    if (!result) {
      check(!budget, '/shaderBudget', 'cannot enforce a shader budget without compiled WebGPU stages')
      check(
        !materialBudget,
        '/materialBudget',
        'cannot enforce a material budget without compiled WebGPU stages',
      )
      return
    }
    const index = targets.length,
      path = child('/prewarm/targets', index)
    const draws: ShaderDraw[] = [],
      objects = new Set<object>(),
      modules = new Set<number>(),
      pipelines = new Set<number>()
    for (const { object, material, handle, vertex, fragment } of result.compiled) {
      const id = linkedMaterialId(material)
      const where = path + ' / ' + (id || object.name || material.type)
      let pipeline = pipelineIds.get(handle)
      if (pipeline === undefined) {
        pipeline = links.length
        pipelineIds.set(handle, pipeline)
        links.push({ vertex: module(vertex, where), fragment: module(fragment, where) })
      }
      const link = links[pipeline]
      pipelines.add(pipeline)
      modules.add(link.vertex)
      modules.add(link.fragment)
      if ((object as { isMesh?: boolean }).isMesh) objects.add(object)
      const info = object.userData.vfx
      const source =
        id &&
        info?.material === id &&
        typeof info.effect === 'string' &&
        typeof info.layer === 'string' &&
        typeof info.output === 'string'
          ? { effect: info.effect as string, layer: info.layer as string, output: info.output as string }
          : undefined
      draws.push({
        object: object.name,
        pipeline,
        transparent: material.transparent,
        ...(id && { material: id }),
        ...(source && { source }),
      })
    }
    const uncompiled = meshes - objects.size
    check(
      !(budget || materialBudget) || uncompiled === 0,
      path,
      `cannot enforce shader budget with ${uncompiled} uncompiled meshes. Check camera layers and visibility`,
    )
    peak('pipelinesPerTarget', pipelines.size, path)
    let wgslBytes = 0
    for (const stage of modules) wgslBytes += stages[stage].bytes
    targets.push({
      ...result.description,
      draws,
      modules: modules.size,
      pipelines: pipelines.size,
      wgslBytes,
      uncompiled,
    })
    // All limits are monotonic. Do not compile the remaining destinations
    // after the current target has made the replacement ineligible.
    enforceLimits(budget, '/shaderBudget', totals(), key => {
      if (key in peaks) return 'Review ' + causes[key as Peak]
      return 'Review ' + path + ' and the largest shared stage at ' + causes.wgslBytesPerStage
    })
    materials.add(index, draws)
  }
  function totals() {
    return { ...peaks, pipelines: links.length, modules: stages.length, wgslBytes: bytes }
  }
  function finish(): ShaderCostReport | null {
    if (!targets.length) return null
    return freeze({ version: 1, ...totals(), targets, links, stages, materials: materials.finish() })
  }
  return { add, finish }
}
