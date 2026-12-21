import type { Group, WebGPURenderer } from 'three/webgpu'
import type { EffectDefinition, EffectInstance, PlayOptions } from '../../index.ts'
import { check } from '../../error.ts'
import type { RendererOptions, RenderPlay } from '../contracts.ts'
import type { ScenePipeline } from '../passes/scene-pipeline.ts'
import type { WarmupReport } from '../prewarm.ts'
import type { DrawStats } from '../renderer.ts'
import { VfxRuntime, type LoadOptions } from '../runtime.ts'
import type { EffectInputs, SimulationModule } from './definition.ts'

/** Only effects using this helper retain the particle runtime. */
export function simulation<I extends EffectInputs = EffectInputs>(
  options: Omit<SimulationModule<I>, 'prepare'>,
): SimulationModule<I> {
  return Object.freeze({ ...options, prepare: prepareSimulation })
}

/** One playable definition plus the definitions referenced by its parts.
 * Static resources are borrowed. The runtime owns assets loaded from URLs. */
export interface CompositeSimulation<D extends EffectDefinition = EffectDefinition>
  extends Readonly<Pick<LoadOptions, 'assets' | 'programs' | 'fields' | 'globals'>> {
  readonly definition: D
  readonly parts?: readonly EffectDefinition[]
  readonly runtime?: Omit<RendererOptions, 'renderer' | 'maxPlays'>
}

type Preparation = Pick<LoadOptions, 'camera' | 'scene' | 'targets' | 'signal'> & {
  readonly renderer: WebGPURenderer
  readonly pipeline?: ScenePipeline
  readonly maxPlays: number
}

export type SimulationPlay<D extends EffectDefinition = EffectDefinition> = Pick<
  EffectInstance<D>,
  'state' | 'time' | 'setParameter' | 'resetParameter' | 'sendEvent' | 'stop' | 'dispose'
>

export interface PreparedSimulation<D extends EffectDefinition = EffectDefinition> {
  /** Attach once to the player's world group. Individual origins live on the plays. */
  readonly root: Group
  readonly warmup: WarmupReport
  /** Named binding callbacks supply world poses whenever the runtime samples a play. */
  play(
    options: Omit<PlayOptions<D>, 'createOutput'> & Pick<RenderPlay, 'quaternion' | 'scale'>,
  ): SimulationPlay<D>
  /** Advance all plays once after updating the procedural anchors. */
  update(dt: number): DrawStats
  dispose(): Promise<void>
}

/** Prepare one shared renderer and timeline owner for the composite player. */
export async function prepareSimulation<const D extends EffectDefinition>(
  simulation: CompositeSimulation<D>,
  { renderer, camera, scene, pipeline, maxPlays, targets, signal }: Preparation,
): Promise<PreparedSimulation<D>> {
  check(Number.isSafeInteger(maxPlays) && maxPlays > 0, '/maxPlays', 'expected a positive integer')
  const { definition, parts = [], assets, programs, fields, globals } = simulation
  const runtime = new VfxRuntime(renderer, { ...pipeline?.inputs, ...simulation.runtime, maxPlays })
  try {
    const id = definition.id
    const { warmup } = await runtime.replace([definition, ...parts], {
      camera,
      scene,
      targets,
      signal,
      assets,
      programs,
      fields,
      globals,
      // The prewarmer caps reservations independently of the live play limit.
      copies: Math.min(maxPlays, 4096),
    })
    signal?.throwIfAborted()
    return {
      root: runtime.root,
      warmup,
      // Runtime lookup erases the definition type. This entry always plays D.
      play: options => runtime.play(id, options) as SimulationPlay<D>,
      update: dt => runtime.update(dt),
      dispose: () => runtime.dispose(),
    }
  } catch (error) {
    try {
      await runtime.dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Failed to release composite simulation')
    }
    throw error
  }
}
