import { materialOutputs, materialRenderState, type MaterialProgramSpec } from '../src/index.ts'

/** Small, fully declared surface for CPU-only simulation tests. */
export function spec(id: string, ports: readonly string[] = []): MaterialProgramSpec {
  const parameters = Object.fromEntries(
    ports.map(k => [
      k,
      {
        type: 'float',
        unit: 'ratio',
        mode: 'absolute',
        default: k === 'gain' ? 1 : 0,
        stage: 'fragment',
        animatable: true,
        ...(k === 'dissolve' && { min: 0, max: 1 }),
      } as const,
    ]),
  )
  return {
    id,
    ports,
    parameters,
    family: 'UnitSurface@1',
    variant: 'unit',
    requirements: { outputs: materialOutputs, semantics: [], attributes: ['position'] },
    render: materialRenderState({ queue: 3000 }),
  }
}
