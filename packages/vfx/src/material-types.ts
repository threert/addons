import type { DataRead } from './data/types.ts'
import type { Curve } from './model.ts'

import type { MaterialProgramSpec, MaterialPort } from './material-contract.generated.ts'
export * from './material-contract.generated.ts'

export type MaterialVec4 = readonly [number, number, number, number]
type Component = DataRead<'float'>
export type MaterialComponents = readonly [Component, Component, Component, Component]
export type MaterialBinding =
  | DataRead
  | MaterialVec4
  | { components: MaterialComponents }
  | { curve: Curve; sample?: 'current' | 'stepStart' }
  | { particle: 'phase' }
export interface MaterialPlan {
  readonly specs: Readonly<Record<string, MaterialProgramSpec>>
  readonly parameters: readonly string[]
  readonly bindings: readonly {
    readonly layer: string
    readonly output: string
    readonly material: string
    readonly input: string
    readonly source: 'constant' | 'curve' | 'phase' | 'param' | 'data'
    readonly type: MaterialPort['type']
    readonly unit: string
    readonly stage: MaterialPort['stage']
  }[]
}
