import { choice, expect, invalid } from '../composition/checks.ts'
import type { Operand } from '../composition/types.ts'
import {
  blendStates,
  materialDomains,
  type MaterialProgramSpec,
  type MaterialRenderOptions,
  type MaterialSemantic,
} from '../material-contract.generated.ts'
import { resolveProgramRender } from '../program-spec.ts'

export { materialDomains, type MaterialDomain } from '../material-contract.generated.ts'

/** Validated, serializable domain outputs. The fragment graph owns the offset
 * operand and its dependencies, including any texture or scene reads. */
export type DomainOutput =
  | { readonly domain: 'surface' | 'screen' | 'decal' }
  | { readonly domain: 'distortion'; readonly offset: Operand }

export function lowerDomain(
  raw: Record<string, unknown>,
  read: (value: unknown, path: string) => Operand,
): DomainOutput {
  const domain = raw.domain === undefined ? 'surface' : choice(raw.domain, materialDomains, '/domain')
  if (domain !== 'surface' && raw.model !== 'unlit') {
    invalid('/model', raw.model, 'unlit', 'Screen, distortion and decal materials require an unlit surface.')
  }
  if (domain === 'screen' || domain === 'decal') {
    for (const key of ['vertex', 'streams'])
      if (raw[key] !== undefined) {
        invalid(
          '/' + key,
          raw[key],
          'host geometry',
          'The host supplies the full-screen triangle and receiver coordinates. Omit custom vertex programs and mesh attributes.',
        )
      }
  }
  if (domain === 'distortion') {
    if (raw.offset === undefined)
      invalid('/offset', raw.offset, 'vec2', 'Distortion materials require a screen UV offset.')
    return { domain, offset: expect(read(raw.offset, '/offset'), '/offset', 'vec2') }
  }
  if (raw.offset !== undefined)
    invalid('/offset', raw.offset, 'distortion', 'Only distortion materials support a screen UV offset.')
  return { domain }
}

/** Make the resource and draw contract explicit for offline checks as well as
 * for WebGPU hosts. Render options can override ordinary surface state freely. */
export function finalizeDomain(
  spec: MaterialProgramSpec,
  { domain }: DomainOutput,
  options: MaterialRenderOptions = {},
): MaterialProgramSpec {
  if (domain === 'surface') return { ...spec, domain }
  const screen = domain === 'screen',
    distortion = domain === 'distortion'
  const { requirements, render } = spec
  if (options.depthWrite)
    invalid(
      '/options/render/depthWrite',
      true,
      false,
      'Scene overlays preserve the depth of the receiving surface.',
    )
  if (options.colorWrite === false)
    invalid('/options/render/colorWrite', false, true, 'Scene overlays must write color.')
  if (screen && options.depthTest !== undefined && options.depthTest !== 'always') {
    invalid(
      '/options/render/depthTest',
      options.depthTest,
      'always',
      'Geometry depth must not affect full-screen triangle coverage.',
    )
  }
  if (screen && options.side === 'back')
    invalid(
      '/options/render/side',
      'back',
      'front',
      'Only the front face of the full-screen triangle is visible.',
    )

  const semantics = new Set<MaterialSemantic>(requirements.semantics)
  semantics.add('screenUV')
  if (distortion) semantics.add('eyeDepth')
  const normal = semantics.has('worldNormal')
  const depth = !screen || normal || semantics.has('worldPosition') || semantics.has('eyeDepth')
  const state = resolveProgramRender(
    {
      ...render,
      depthTest: screen ? 'always' : render.depthTest,
      queue: 3000,
      coverage: 'alpha',
      blend: blendStates.straight,
      depthWrite: false,
    },
    { ...options, depthWrite: false },
  )
  return {
    ...spec,
    domain,
    render: state,
    requirements: {
      ...requirements,
      semantics: [...semantics],
      ...(!distortion && { outputs: ['mesh'], attributes: ['position'] }),
      ...(distortion && { sceneColor: true }),
      ...(depth && { sceneDepth: true }),
      ...((distortion || normal) && { usesFragmentDerivatives: true }),
    },
  }
}
