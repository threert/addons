import type * as T from 'three/webgpu'
import type { EffectFrame, EffectProgram } from '../types.ts'
import type { QualityFrame } from '../quality/index.ts'
import type { MaterialVariantBudget } from '../variants.ts'
import type { ExecutionMode, PoolPolicy } from '../execution/index.ts'
import type { GpuStageKernels } from './stages/index.ts'
import type { GpuParticleDepthFrame } from './pool/index.ts'
import type { PerformanceGrant } from '../quality/performance.ts'
import type { VfxDiagnostics } from './diagnostics/index.ts'

export interface RenderPlay {
  /** Unique within the renderer, stable for the play's entire lifetime. */
  readonly id: string
  readonly program: EffectProgram
  readonly frame: EffectFrame
  readonly seed?: number
  readonly priority?: number
  readonly qualityGroup?: string
  /** Optional transform of emitter offsets around the sampled world anchor. */
  readonly quaternion?: readonly [number, number, number, number]
  readonly scale?: number
  readonly slot?: number
}
export interface RendererOptions {
  /** Linear scene color and positive eye depth, both before transparent passes. */
  sceneColor?: (uv: T.Node<'vec2'>) => T.Node<'vec4'>
  sampleSceneDepth?: (uv: T.Node<'vec2'>) => T.Node<'float'>
  renderer?: T.WebGPURenderer
  /** Preserve particle identity and previous geometry for the motion pass. */
  particleMotion?: boolean
  /** Host-owned typed channel registry shared by resident emitters. */
  gpuChannels?: import('./channels/index.ts').GpuChannels
  /** Effect and layer names route a channel row to an authored burst track. */
  channelBursts?: import('./channels/index.ts').GpuChannelBursts
  mode?: ExecutionMode
  /** Select persistent, GPU-owned simulation per eligible emitter. */
  pool?: PoolPolicy
  /** Share one encoder across independent pool updates when safe. Defaults to true. */
  batchSubmissions?: boolean
  /** Trusted host kernels. Effect data can reference a kernel by name only. */
  stageKernels?: GpuStageKernels
  /** Device-resident depth views, keyed by declared host surface name. */
  depthSurfaces?: Readonly<Record<string, () => GpuParticleDepthFrame>>
  /** Device surfaces are borrowed for the lifetime of the renderer. */
  gpuSurfaces?: import('./sampling/index.ts').GpuSurfaceBindings
  /** Optional per-runtime inspector. Ownership stays with the caller. */
  diagnostics?: VfxDiagnostics
  /** Maximum distinct logical shader and pipeline requests for one prepared library. */
  variantBudget?: MaterialVariantBudget
  maxPlays?: number
  maxLights?: number
  maxParticles?: number
  maxRibbons?: number
  maxTrails?: number
  maxArcs?: number
  maxMeshes?: number
}
export interface LampUniforms {
  lamps: { value: T.Matrix4 }
  colors: { value: T.Matrix4 }
  charge: { value: number }
}
export interface DrawFrame {
  clock: number
  /** Integration interval in seconds. Defaults to 1/pool.hz or 1/120, including on paused frames. */
  step: number
  views?: readonly T.PerspectiveCamera[]
  /** One camera per sorted submission. Defaults to the first view, then
   * VfxRuntime's preparation camera. A standalone renderer has no default. */
  sortCamera?: T.Camera
  /** A grant from the host's shared frame budget controller. */
  performance?: PerformanceGrant
  quality?: 'full' | 'adaptive'
  budget?: number
  budgets?: Partial<Record<'particles' | 'ribbons' | 'lights' | 'meshes' | 'arcs', number>>
  lamps?: LampUniforms
  visible?: (playId: string, layer: string) => boolean
  /** Per-output mask. The original settings.output is named "main". */
  outputVisible?: (playId: string, layer: string, output: string) => boolean
}
export interface RenderPass<Stats> {
  readonly root: T.Group
  prepare(plays: readonly RenderPlay[], frame: DrawFrame, quality: QualityFrame): void
  render(): Stats
  dispose(): void
}
