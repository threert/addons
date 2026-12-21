import type { MaterialPort, MaterialProgramSpec, MaterialStream } from '../material-contract.generated.ts'
import { invalid, valueTypes } from './checks.ts'
import type { Stage } from './operators.ts'
import { needsDerivatives } from './prune.ts'
import type { CompositionPlan, ExpressionStagePlan, Operand, Instruction } from './types.ts'

/** Read the same stage-local cache used to lower the graph. Do not traverse a
 * source node a second time or turn a shared read into multiple sample charges. */
export function stagePlan(
  stage: Stage,
  instructions: readonly Instruction[],
  nodes: ReadonlyMap<string, Operand>,
  inputs: ReadonlySet<ExpressionStagePlan['inputs'][number]>,
  streams: ReadonlySet<string>,
  ports: ReadonlyMap<string, MaterialPort['stage']>,
): ExpressionStagePlan {
  const textures: Record<string, number> = {}
  for (const item of instructions)
    if ('sample' in item) textures[item.sample] = (textures[item.sample] ?? 0) + 1
  return {
    nodes: Object.fromEntries([...nodes].map(([name, op]) => [name, op.type])),
    inputs: [...inputs].sort(),
    parameters: [...ports]
      .filter(([, pass]) => pass === stage || pass === 'both')
      .map(([name]) => name)
      .sort(),
    streams: [...streams].sort(),
    textures,
    instructions: instructions.length,
    usesDerivatives: instructions.some(needsDerivatives),
  }
}

export function interpolationUsage(
  vertex: CompositionPlan['vertex'],
  streams: readonly MaterialStream[],
  budget?: number,
) {
  let locations = 0,
    components = 0
  function reserve(type: Operand['type'], path: string) {
    components += valueTypes.indexOf(type) + 1
    locations++
    if (budget !== undefined && locations > budget)
      invalid(
        path,
        locations,
        budget,
        'Custom vertex outputs and mesh streams exceed the available interpolation locations.',
      )
  }
  streams.forEach((s, i) => {
    if (s.stage !== 'vertex') reserve(s.type, '/streams/' + i + '/stage')
  })
  const count = locations
  for (const [name, output] of Object.entries(vertex?.varyings ?? {}))
    reserve(output.type, '/vertex/varyings/' + name)
  return { locations, components, streams: count, varyings: locations - count }
}

/** Material texture reads are per invocation. Scene reads belong to the
 * fragment stage and include the samples required by the output domain. */
export function samplingUsage(
  stages: Pick<CompositionPlan['expressions'], 'vertex' | 'fragment'>,
  instructions: readonly Instruction[],
  domain: CompositionPlan['domain']['domain'],
): NonNullable<MaterialProgramSpec['requirements']['sampling']> {
  const count = (stage: ExpressionStagePlan) => Object.values(stage.textures).reduce((sum, n) => sum + n, 0)
  const inputs = stages.fragment.inputs
  const receiver =
    domain === 'screen' &&
    (inputs.includes('depth') || inputs.includes('position') || inputs.includes('normal'))
  const center = receiver || domain === 'decal' || domain === 'distortion' || inputs.includes('sceneDepth')
  let sceneColor = Number(domain === 'distortion'),
    sceneDepth = Number(center) + Number(domain === 'distortion')
  for (const item of instructions)
    if ('scene' in item) {
      if (item.scene === 'depth') sceneDepth++
      else sceneColor++
    }
  return { vertex: count(stages.vertex), fragment: count(stages.fragment), sceneColor, sceneDepth }
}
