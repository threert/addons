import type * as T from 'three/webgpu'
import { record, id as inputName } from '../../source.ts'
import { check, child } from '../../error.ts'
import { timing, type EffectTiming } from './timeline.ts'
import type { EventInfo, Value } from '../../types.ts'
import type { GeometrySource } from '../geometry/index.ts'
import type { MotionDefinition } from '../motion/index.ts'
import type { ScenePipeline } from '../passes/scene-pipeline.ts'
import type { MaterialContext, MaterialProgram } from '../program.ts'
import {
  orderLinkedLayers,
  type LayerAnchor,
  type AnchorSample,
  type AnchorRibbonOptions,
} from '../links/index.ts'
import type { CompositeSimulation, prepareSimulation } from './simulation.ts'
import type { InputValues, PlayOnly } from './inputs.ts'

export type EffectInputs = Readonly<Record<string, unknown>>
export { requiredInput } from './inputs.ts'
export interface LayerFrame<I extends EffectInputs = EffectInputs> {
  readonly time: number
  readonly dt: number
  readonly elapsed: number
  readonly release: number
  readonly inputs: Readonly<I>
  signalData(name: string): EventInfo['data']
  readonly seed: number
  readonly params: Readonly<Record<string, number>>
  /** Send a named occurrence from this play. Later dependents see it in the same tick. */
  emit(name: string, data?: EventInfo['data']): void
  since(signal: string): number
  sample(anchor: LayerAnchor): AnchorSample
}
export interface NativeComponent<I extends EffectInputs = EffectInputs> {
  readonly object: T.Object3D
  update?(frame: LayerFrame<I>): void
  dispose(): void
}
type Links = { readonly dependsOn?: readonly (string | LayerAnchor)[] }
export interface EffectPreparation {
  readonly scene: T.Scene
  readonly renderer?: T.WebGPURenderer
  readonly camera?: T.Camera
  readonly pipeline?: ScenePipeline
  readonly signal?: AbortSignal
}
export interface EffectResources {
  dispose(): void | Promise<void>
}
type Prepare<R extends EffectResources> = (context: EffectPreparation) => R | Promise<R>
export interface EffectContext<I extends EffectInputs = EffectInputs> {
  readonly resources?: EffectResources
  readonly inputs: Readonly<I>
  readonly seed: number
  readonly renderer?: T.WebGPURenderer
  readonly camera?: T.Camera
  readonly pipeline?: ScenePipeline
  readonly params: Readonly<Record<string, number>>
}
export interface NativeLayer<I extends EffectInputs = EffectInputs> extends Links {
  readonly kind: 'native'
  create(context: EffectContext<I>): NativeComponent<I>
}
export interface RibbonLayer extends AnchorRibbonOptions {
  readonly kind: 'ribbon'
  readonly source: LayerAnchor
}
export type MeshInputs = Readonly<Record<string, number | readonly number[]>>
export interface MeshProgram {
  readonly spec?: MaterialProgram['spec']
  createMeshMaterial(options?: Pick<MaterialContext, 'sceneColor' | 'sampleSceneDepth' | 'sceneDepth'>): {
    readonly material: T.Material
    update(time: number, inputs?: MeshInputs): void
    dispose(): void
  }
}
export interface MeshLayer<I extends EffectInputs = EffectInputs> extends Links {
  readonly kind: 'mesh' | 'instances'
  readonly geometry: GeometrySource
  readonly material: T.Material | MeshProgram
  readonly motion?: MotionDefinition
  readonly count: number
  inputs?(frame: LayerFrame<I>): MeshInputs
  readonly renderOrder?: number
  readonly frustumCulled?: boolean
}
export type EffectLayer<I extends EffectInputs = EffectInputs> = MeshLayer<I> | RibbonLayer | NativeLayer<I>
export interface SimulationModule<I extends EffectInputs = EffectInputs> extends CompositeSimulation {
  readonly prepare: typeof prepareSimulation
  readonly anchors?: Readonly<Record<string, LayerAnchor>>
  parameters?(frame: LayerFrame<I>): Record<string, Value>
}
export interface LayerPlan {
  readonly id: string
  readonly layer: EffectLayer
  readonly dependsOn: readonly (LayerAnchor | string)[]
  readonly instances: number | null
}
export interface AuthoredEffect<I extends EffectInputs = EffectInputs> extends EffectTiming {
  readonly inputs?: Readonly<I>
  readonly prepare?: Prepare<EffectResources>
  readonly order: readonly LayerPlan[]
  readonly simulation?: SimulationModule
}
export type EffectSource<
  I extends EffectInputs = EffectInputs,
  R extends EffectResources = EffectResources,
> = Omit<EffectTiming, 'id' | 'duration'> & {
  readonly duration: number | 'manual'
  readonly id?: string
  readonly inputs?: I
} & (
    | {
        readonly prepare?: never
        readonly create: NativeLayer<InputValues<I>>['create']
        readonly layers?: never
        readonly simulation?: never
      }
    | {
        readonly prepare: Prepare<R>
        create(
          context: EffectContext<InputValues<I>> & { readonly resources: R },
        ): NativeComponent<InputValues<I>>
        readonly layers?: never
        readonly simulation?: never
      }
    | {
        readonly layers: Readonly<Record<string, EffectLayer<InputValues<I>>>>
        readonly simulation?: SimulationModule<InputValues<I>>
        readonly create?: never
        readonly prepare?: never
      }
  )
type MeshOptions<I extends EffectInputs> = Omit<MeshLayer<I>, 'kind' | 'count'>
export function mesh<I extends EffectInputs = EffectInputs>(options: MeshOptions<I>): MeshLayer<I> {
  return { ...options, kind: 'mesh', count: 1 }
}
export function instances<I extends EffectInputs = EffectInputs>(
  options: MeshOptions<I> & { count: number },
): MeshLayer<I> {
  return { ...options, kind: 'instances' }
}
export function native<I extends EffectInputs = EffectInputs>(
  options: Omit<NativeLayer<I>, 'kind'>,
): NativeLayer<I> {
  return { ...options, kind: 'native' }
}
export function ribbon(options: Omit<RibbonLayer, 'kind'>): RibbonLayer {
  return { ...options, kind: 'ribbon' }
}

type PreparedSource<I extends EffectInputs, R extends EffectResources> = Extract<
  EffectSource<I, R>,
  { prepare: Prepare<R> }
>
type PlainSource<I extends EffectInputs> = Exclude<EffectSource<I>, { prepare: Prepare<EffectResources> }>
export function defineEffect<
  I extends EffectInputs = EffectInputs,
  R extends EffectResources = EffectResources,
>(source: PreparedSource<I, R> & { readonly inputs?: never }): AuthoredEffect<PlayOnly<I>>
export function defineEffect<
  I extends EffectInputs = EffectInputs,
  R extends EffectResources = EffectResources,
>(source: PreparedSource<I, R>): AuthoredEffect<I>
export function defineEffect<I extends EffectInputs = EffectInputs>(
  source: PlainSource<I> & { readonly inputs?: never },
): AuthoredEffect<PlayOnly<I>>
export function defineEffect<I extends EffectInputs = EffectInputs>(source: PlainSource<I>): AuthoredEffect<I>
export function defineEffect(source: EffectSource): AuthoredEffect {
  const { simulation, create, prepare, id = 'effect' } = source
  check(
    !('create' in source) || (!('layers' in source) && !('simulation' in source)),
    '/create',
    'choose create or layers',
  )
  if (prepare !== undefined)
    check(
      typeof prepare === 'function' && typeof create === 'function',
      '/prepare',
      'prepare requires a native create callback',
    )
  if (source.inputs !== undefined) {
    record(source.inputs, '/inputs')
    for (const key of Object.keys(source.inputs)) inputName(key, child('/inputs', key))
  }
  const inputs = source.inputs && Object.freeze({ ...source.inputs })
  const layers = create === undefined ? source.layers : { main: native({ create }) }
  if (simulation)
    check(
      typeof simulation.prepare === 'function',
      '/simulation',
      'use simulation() to attach a particle simulation',
    )
  const clock = timing(
    {
      id,
      duration: source.duration,
      holdAt: source.holdAt,
      loop: source.loop,
      params: source.params,
      timeline: source.timeline,
    },
    layers,
    !!simulation,
  )
  const plans: LayerPlan[] = Object.entries(layers).map(([id, layer]) => {
    const path = child('/layers', id)
    check(
      layer && ['mesh', 'instances', 'ribbon', 'native'].includes(layer.kind),
      path,
      'invalid layer module',
    )
    if (layer.kind === 'native')
      check(typeof layer.create === 'function', path + '/create', 'expected a component factory')
    const dependsOn = layer.kind === 'ribbon' ? [layer.source] : (layer.dependsOn ?? [])

    if (layer.kind === 'mesh' || layer.kind === 'instances') {
      check(
        Number.isSafeInteger(layer.count) &&
          layer.count > 0 &&
          (layer.kind === 'instances' || layer.count === 1),
        path + '/count',
        'expected a positive instance count',
      )
      check(layer.geometry && layer.material, path, 'expected geometry and material')
      check(
        !layer.inputs || 'createMeshMaterial' in layer.material,
        path + '/inputs',
        'expected a material program',
      )
      if (layer.renderOrder !== undefined)
        check(Number.isFinite(layer.renderOrder), path + '/renderOrder', 'expected a finite number')
    }
    return Object.freeze({
      id,
      layer: Object.freeze({ ...layer }),
      dependsOn: Object.freeze([...dependsOn]),
      instances: 'count' in layer ? layer.count : null,
    })
  })
  const order = orderLinkedLayers(plans)
  const sources = new Map(order.map(p => [p.id, p.layer]))
  function verify(a: string | LayerAnchor, path: string) {
    if (typeof a === 'string') return
    const target = sources.get(a.layer)
    check(target, path, 'missing anchor source ' + a.layer)
    if (target.kind === 'instances' || target.kind === 'mesh') {
      if (a.instance !== undefined)
        check(
          target.kind === 'instances' && a.instance < target.count,
          path,
          'instance index is out of bounds',
        )
      check(target.motion?.mode !== 'gpu', path, 'GPU motion cannot provide a CPU attachment')
    }
  }
  for (const plan of order) for (const a of plan.dependsOn) verify(a, child('/layers', plan.id))
  if (simulation) {
    for (const [name, a] of Object.entries(simulation.anchors ?? {})) {
      check(
        Object.hasOwn(simulation.definition.bindings ?? {}, name),
        child('/simulation/anchors', name),
        'unknown simulation binding',
      )
      verify(a, child('/simulation/anchors', name))
    }
    for (const name of Object.keys(simulation.definition.bindings ?? {}))
      check(
        Object.hasOwn(simulation.anchors ?? {}, name),
        child('/simulation/anchors', name),
        'missing simulation binding',
      )
  }
  return Object.freeze({ ...clock, inputs, prepare, order: Object.freeze([...order]), simulation })
}
