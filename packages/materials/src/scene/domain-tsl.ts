import type { Node, NodeMaterial } from 'three/webgpu'
import { screenUV, vec4 } from 'three/tsl'
import type { Operand } from '../composition/types.ts'
import { MaterialError } from '../parameters.ts'
import type { MaterialContext, MaterialProgramSpec } from '../program-types.ts'
import type { DomainOutput } from './domain.ts'
import { checkedSample } from './inputs.ts'

/** Check availability without invoking a sampler. Host functions execute only
 * while lowering a graph, once per authored read, never during cache lookup. */
export function validateDomainContext(spec: MaterialProgramSpec, context: MaterialContext) {
  if (spec.requirements.sceneColor && !context.sceneColor) {
    throw new MaterialError(
      'MISSING_SAMPLER',
      '/context/sceneColor',
      undefined,
      'function',
      'Provide a sampler for the linear scene color from the previous pass.',
    )
  }
  if (
    spec.requirements.sceneDepth &&
    !context.sampleSceneDepth &&
    (!context.sceneDepth || spec.domain === 'distortion')
  ) {
    throw new MaterialError(
      'MISSING_SAMPLER',
      '/context/sampleSceneDepth',
      undefined,
      'function',
      'Provide scene depth in meters. Distortion materials also need depth at offset coordinates.',
    )
  }
}

/** The composition's RGB modulates the unlit, refracted backdrop. Its opacity
 * controls the blend. A displaced tap must be in bounds and behind the effect,
 * both at the current point and where the offset lands. */
export function installDomain(
  material: NodeMaterial,
  context: MaterialContext,
  output: DomainOutput,
  read: (op: Operand) => Node,
) {
  if (output.domain === 'surface') return
  material.fog = material.lights = material.toneMapped = false
  if (output.domain !== 'distortion') return
  const center = context.screenUV ?? screenUV
  const offset = read(output.offset) as Node<'vec2'>
  const q = center.add(offset)
  const inside = q.x
    .greaterThanEqual(0)
    .and(q.x.lessThan(1))
    .and(q.y.greaterThanEqual(0))
    .and(q.y.lessThan(1))
  // Share the current pixel with depth expressions in the surface and offset.
  const here = read({ type: 'float', value: { input: 'sceneDepth' } }) as Node<'float'>
  const there = checkedSample(context.sampleSceneDepth!(q.saturate()), 'float')
  const valid = inside.and(here.greaterThanEqual(context.depth)).and(there.greaterThanEqual(context.depth))
  const sample = checkedSample(context.sceneColor!(valid.select(q, center)), 'vec4')
  const surface = material.colorNode as Node<'vec4'>
  material.colorNode = vec4(sample.rgb.mul(surface.rgb), surface.a)
}
