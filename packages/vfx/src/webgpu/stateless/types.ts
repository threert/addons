import type * as T from 'three/webgpu'
import type { ParameterSource } from '../../collection.generated.ts'
import type { ShaderCostReport } from '../../analysis/shaders.ts'
import type { StatelessLimits, StatelessPlan, StatelessTrigger } from '../../stateless/index.ts'
import type { EffectProgram } from '../../types.ts'
import type { StaticResources } from '../assets.ts'
import type { RendererOptions } from '../contracts.ts'
import type { WarmupOptions } from '../prewarm.ts'
import type { FrameCounts } from './table.ts'

export interface StatelessRendererOptions
  extends StatelessLimits,
    Pick<WarmupOptions, 'camera' | 'scene' | 'targets' | 'shaderBudget' | 'materialBudget' | 'signal'>,
    Pick<RendererOptions, 'sceneColor' | 'sampleSceneDepth'> {
  readonly program: EffectProgram
  /** Borrowed. Once values are captured by setTriggers. Live values are pinned per seek. */
  readonly globals?: ParameterSource
  /** Borrowed from the host. Released by the host after renderer disposal. */
  readonly assets: StaticResources
}
export interface StatelessSeek {
  /** Cap on submitted particle slots, after whole-burst frustum rejection. */
  readonly budget?: number
  /** A burst remains visible if any supplied camera can see its lifetime bound. */
  readonly views?: readonly T.PerspectiveCamera[]
}
export interface StatelessFrame extends Readonly<FrameCounts> {
  readonly time: number
  readonly dispatches: 0
  readonly ticks: 0
}
export interface StatelessRenderer {
  readonly root: T.Group
  readonly disposed: boolean
  readonly plan: StatelessPlan
  readonly shaders: ShaderCostReport | null
  /** Replace all triggers atomically. Call seek to present the new table. */
  setTriggers(triggers: readonly StatelessTrigger[]): void
  seek(seconds: number, options?: StatelessSeek): StatelessFrame
  dispose(): void
}
