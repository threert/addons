import type { MeshBasicNodeMaterial, Node } from 'three/webgpu'
import type {
  MaterialPort,
  MaterialProgramSpec,
  MaterialRenderOptions,
  MaterialTextureSlot,
  ScalarUnit,
} from '../material-contract.generated.ts'
import type { MaterialContext, MaterialProgram } from '../program-types.ts'

type RGB = readonly [number, number, number]
type RGBA = readonly [number, number, number, number]
type Bounds = { readonly min?: number; readonly max?: number }
type Stage = MaterialPort['stage']
export type CustomParameter = { readonly stage?: Stage } & (
  | ({ readonly type?: 'float'; readonly default: number; readonly unit?: ScalarUnit } & Bounds)
  | { readonly type: 'color'; readonly default: RGB }
  | ({ readonly type: 'vec3'; readonly default: RGB; readonly unit?: string } & Bounds)
  | ({ readonly type: 'vec4'; readonly default: RGBA; readonly unit?: string } & Bounds)
)
export type CustomParameters = Readonly<Record<string, CustomParameter>>
export type CustomTextures = Readonly<Record<string, MaterialTextureSlot>>
type Value<T> = T extends { type: 'vec4' } ? RGBA : T extends { type: 'color' | 'vec3' } ? RGB : number
type ShaderNode<T> = T extends { type: 'vec4' }
  ? Node<'vec4'>
  : T extends { type: 'color' | 'vec3' }
    ? Node<'vec3'>
    : Node<'float'>
type Available<T, S extends Stage> = {
  [K in keyof T]: T[K] extends { stage: Exclude<Stage, S | 'both'> } ? never : K
}[keyof T] &
  string
export type CustomValues<P extends CustomParameters> = { readonly [K in keyof P]?: Value<P[K]> }

export type ShaderContext<
  P extends CustomParameters,
  T extends CustomTextures,
  S extends 'vertex' | 'fragment',
> = Omit<MaterialContext, 'inputs' | 'varyings'> & {
  readonly inputs: { readonly [K in Available<P, S>]: ShaderNode<P[K]> }
  /** Standalone mesh vertices are in object space after instancing. Fragments and effect draws use world space. */
  readonly space: S extends 'vertex' ? 'local' | 'world' : 'world'
  readonly sample: (
    slot: Available<T, S>,
    uv: Node<'vec2'>,
    ...level: S extends 'vertex' ? [Node<'float'>] : [Node<'float'>?]
  ) => Node<'vec4'>
}
export type ShaderVertex = Node<'vec3'> | { readonly position: Node<'vec3'>; readonly normal?: Node<'vec3'> }
export type ShaderFragment =
  Node<'vec4'> | Node<'vec3'> | { readonly color: Node<'vec3'>; readonly opacity?: Node<'float'> | number }
export interface CustomMaterialDefinition<P extends CustomParameters, T extends CustomTextures> {
  readonly id: string
  /** Use a different key for different static shader specializations of one ID. */
  readonly variant?: string
  readonly parameters?: P
  readonly textures?: T
  readonly requirements?: Partial<Omit<MaterialProgramSpec['requirements'], 'lighting' | 'customVaryings'>>
  readonly render?: MaterialRenderOptions
  /** Conservative maximum vertex travel for culling, in host units. */
  readonly displacement?: number
  readonly vertex?: (context: ShaderContext<P, T, 'vertex'>) => ShaderVertex
  /** Output linear, straight RGBA. The host tint is multiplied once after shading. */
  readonly fragment: (context: ShaderContext<P, T, 'fragment'>) => ShaderFragment
}
export interface MeshMaterialOptions<P extends CustomParameters>
  extends Partial<Pick<MaterialContext, 'sceneColor' | 'sampleSceneDepth' | 'sceneDepth' | 'tint'>> {
  readonly inputs?: CustomValues<P>
  readonly time?: number
}
export interface MeshMaterialBinding<P extends CustomParameters> {
  readonly material: MeshBasicNodeMaterial
  update(timeSeconds: number, inputs?: CustomValues<P>): void
  dispose(): void
}
export interface CustomMaterialProgram<P extends CustomParameters = CustomParameters>
  extends MaterialProgram {
  create(context: MaterialContext): MeshBasicNodeMaterial
  createMeshMaterial(options?: MeshMaterialOptions<P>): MeshMaterialBinding<P>
}
