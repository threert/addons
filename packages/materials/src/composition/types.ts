import type { MaterialDomain, DomainOutput } from '../scene/domain.ts'
import type { CompositionFunctionName, compositionFunctions, CompositionOperation } from './expressions.ts'
import type { CompositionVertex, VertexPlan } from './vertex.ts'
import type {
  MaterialProgramSpec,
  MaterialTextureSlot,
  MaterialStream,
  ScalarUnit,
} from '../material-contract.generated.ts'

export const COMPOSITION_FORMAT = 'threert.material-composition/1'
export const COMPOSITION_ASSET_FORMAT = 'threert.material-asset/1'
export const compositionLimits = Object.freeze({
  nodes: 128,
  instructions: 256,
  layers: 32,
  functions: 32,
  imports: 64,
})
/** Host values available before rasterization and in the fragment stage. */
export const vertexInputs = Object.freeze({
  uv: 'vec2',
  position: 'vec3',
  normal: 'vec3',
  view: 'vec3',
  time: 'float',
  depth: 'float',
} as const)
/** Fragment values shared by materials without a scene sampler or custom vertex stage. */
export const fragmentInputs = Object.freeze({
  ...vertexInputs,
  screenUV: 'vec2',
} as const)
export const compositionInputs = Object.freeze({ ...fragmentInputs, sceneDepth: 'float' } as const)
export const compositionChannels = Object.freeze([
  'x',
  'y',
  'z',
  'w',
  'xy',
  'yx',
  'xz',
  'yz',
  'zw',
  'xyz',
  'zyx',
  'yzw',
  'xyzw',
  'xxx',
  'yyy',
  'zzz',
  'r',
  'g',
  'b',
  'a',
  'rg',
  'gr',
  'rb',
  'gb',
  'ba',
  'rgb',
  'bgr',
  'gba',
  'rgba',
  'bgra',
  'rrr',
  'ggg',
  'bbb',
] as const)
export const surfaceAttributes = Object.freeze({
  color: 'vec3',
  emissive: 'vec3',
  opacity: 'float',
  roughness: 'float',
  metalness: 'float',
  normal: 'vec3',
  clearcoat: 'float',
  clearcoatNormal: 'vec3',
  clearcoatRoughness: 'float',
  iridescence: 'float',
  iridescenceThickness: 'float',
  sheenColor: 'vec3',
  sheenRoughness: 'float',
  transmission: 'float',
  thickness: 'float',
  attenuationColor: 'vec3',
  attenuationDistance: 'float',
  ior: 'float',
  dispersion: 'float',
  anisotropy: 'float',
  anisotropyRotation: 'float',
  thinTransmission: 'float',
  thinMask: 'float',
  thinColor: 'vec3',
  thinThickness: 'float',
} as const)
/** Authored optical film thickness in nanometres. Host maps retain their own range. */
export const iridescenceThicknessBounds = Object.freeze({ min: 0, max: 10_000 })
export const unlitAttributes = Object.freeze(['color', 'emissive', 'opacity'] as const)

type Table<T> = Readonly<Record<string, T>>
type Vec2 = readonly [number, number]
type Vec3 = readonly [number, number, number]
type Vec4 = readonly [number, number, number, number]
export type CompositionValueType = 'float' | 'vec2' | 'vec3' | 'vec4'
export type CompositionParameter =
  | {
      readonly type: 'float'
      readonly unit: ScalarUnit
      readonly default: number
      readonly min: number
      readonly max: number
    }
  | { readonly type: 'color'; readonly default: Vec3 }
  | {
      readonly type: 'vec3'
      readonly unit: string
      readonly default: Vec3
      readonly min: number
      readonly max: number
    }
  | {
      readonly type: 'vec4'
      readonly unit: string
      readonly default: Vec4
      readonly min: number
      readonly max: number
    }

type Channels = { readonly channels?: (typeof compositionChannels)[number] }
type Literal = number | Vec2 | Vec3 | Vec4
type Host =
  | { readonly input: keyof typeof compositionInputs }
  | { readonly param: string }
  | { readonly stream: string }
  | { readonly varying: string }
type NodeValue = Literal | (Channels & { readonly node: string })
export type CompositionValue = NodeValue | (Channels & Host)
export type CompositionArgument = NodeValue | (Channels & { readonly arg: string })

type Catalog = typeof compositionFunctions
type Call<K extends CompositionFunctionName, T> = {
  readonly fn: K
  readonly inputs: Readonly<Record<Catalog[K]['inputs'][number]['name'], T>>
  readonly parameters?: { readonly [P in keyof Catalog[K]['parameters']]?: T }
}
export type CompositionCall<T = CompositionValue> = { readonly call: string; readonly inputs: Table<T> }
type Expression<T> =
  | { [K in CompositionFunctionName]: Call<K, T> }[CompositionFunctionName]
  | CompositionCall<T>
  | CompositionOperation<T>
export type CompositionNode<T = CompositionValue> =
  | Expression<T>
  | { readonly sample: string; readonly uv: T; readonly level?: T }
  /** With no UV, sample at the current fragment. Depth may reuse a host-provided value. */
  | { readonly scene: 'color' | 'depth'; readonly uv?: T }

/** Local functions have lexical arguments and private node names. No implicit host capture. */
export interface CompositionFunction {
  readonly inputs: Table<CompositionValueType>
  readonly nodes: Table<Expression<CompositionArgument>>
  readonly output: CompositionArgument
}
export type CompositionSurface<T = CompositionValue> = { readonly [K in keyof typeof surfaceAttributes]?: T }
export const compositionAssetKinds = Object.freeze(['function', 'mask', 'layer'] as const)
export type CompositionImport = {
  readonly asset: string
  readonly kind: (typeof compositionAssetKinds)[number]
}
export type CompositionImports = Table<CompositionImport>
export type CompositionAsset = {
  readonly format: typeof COMPOSITION_ASSET_FORMAT
  readonly imports?: CompositionImports
  readonly inputs: Table<CompositionValueType>
  readonly nodes: CompositionFunction['nodes']
} & (
  | { readonly kind: 'function'; readonly output: CompositionArgument }
  | { readonly kind: 'mask'; readonly output: Exclude<CompositionArgument, Vec2 | Vec3 | Vec4> }
  | {
      readonly kind: 'layer'
      readonly output: CompositionSurface<CompositionArgument> | CompositionCall<CompositionArgument>
      readonly mask?: Exclude<CompositionArgument, Vec2 | Vec3 | Vec4>
    }
)
export type CompositionAssets = Table<CompositionAsset>
export interface CompositionLayer {
  readonly id: string
  readonly surface: string
  readonly mask?: CompositionValue
  readonly strength?: CompositionValue
}
interface CompositionData {
  readonly format: typeof COMPOSITION_FORMAT
  readonly imports?: CompositionImports
  readonly domain?: MaterialDomain
  readonly offset?: CompositionValue
  readonly vertex?: CompositionVertex
  readonly streams?: readonly MaterialStream[]
  readonly parameters?: Table<CompositionParameter>
  readonly textures?: Table<MaterialTextureSlot>
  readonly functions?: Table<CompositionFunction>
  readonly nodes?: Table<CompositionNode>
  readonly layers: readonly CompositionLayer[]
}
export type MaterialComposition = CompositionData &
  (
    | { readonly model: 'physical'; readonly surfaces: Table<CompositionSurface | CompositionCall> }
    | {
        readonly model: 'unlit'
        readonly surfaces: Table<Pick<CompositionSurface, (typeof unlitAttributes)[number]> | CompositionCall>
      }
  )

// Validated references are lowered to instruction indices. A graph edge reuses a
// node even when a function reads one argument many times. No path lookups in TSL.
export interface Operand {
  readonly type: CompositionValueType
  /** Original width of a host binding before channel selection. */
  readonly sourceType?: CompositionValueType
  readonly value: Literal | Host | { readonly index: number }
  readonly channels?: string
}
export type Instruction =
  | {
      readonly fn: CompositionFunctionName
      readonly inputs: readonly Operand[]
      readonly parameters: Table<Operand>
    }
  | { readonly sample: string; readonly uv: Operand; readonly level?: Operand }
  | { readonly scene: 'color' | 'depth'; readonly uv: Operand }
  | CompositionOperation<Operand>
export interface LayerInstruction {
  readonly id: string
  readonly fields: { readonly [K in keyof typeof surfaceAttributes]?: Operand }
  readonly mask: Operand
  readonly strength: Operand
}
/** Names and costs after resolving function calls and inferring the host bindings for one stage. */
export interface ExpressionStagePlan {
  readonly nodes: Table<CompositionValueType>
  readonly inputs: readonly (keyof typeof compositionInputs)[]
  readonly parameters: readonly string[]
  readonly streams: readonly string[]
  /** Number of distinct sample instructions per texture slot. */
  readonly textures: Table<number>
  readonly instructions: number
  readonly usesDerivatives: boolean
}
export interface CompositionExpressions {
  readonly vertex: ExpressionStagePlan
  readonly fragment: ExpressionStagePlan
  /** Custom vertex-to-fragment traffic. Renderer-owned locations are excluded. */
  readonly interpolation: {
    readonly locations: number
    readonly components: number
    readonly varyings: number
    readonly streams: number
  }
}
export interface CompositionPlan {
  readonly spec: MaterialProgramSpec
  readonly origins: Table<string>
  readonly source: MaterialComposition
  readonly dependencies: readonly string[]
  readonly domain: DomainOutput
  readonly expressions: CompositionExpressions
  readonly vertex?: VertexPlan
  readonly vertexInstructions?: readonly Instruction[]
  readonly instructions: readonly Instruction[]
  readonly layers: readonly LayerInstruction[]
}
