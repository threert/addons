import type * as T from 'three/webgpu'
import { check, child } from '../../error.ts'
import { timing, type EffectTiming } from './timeline.ts'
import type { EventInfo, Value } from '../../types.ts'
import type { GeometrySource } from '../geometry/index.ts'
import type { MotionDefinition } from '../motion/index.ts'
import {
  orderLinkedLayers,
  type LayerAnchor,
  type AnchorSample,
  type AnchorRibbonOptions,
} from '../links/index.ts'
import type { CompositeSimulation, prepareSimulation } from './simulation.ts'
export interface LayerFrame {
  readonly time: number
  readonly dt: number
  readonly elapsed: number
  readonly seed: number
  readonly params: Readonly<Record<string, number>>
  /** Send a named occurrence from this play. Later dependents see it in the same tick. */
  emit(name: string, data?: EventInfo['data']): void
  since(signal: string): number
  sample(anchor: LayerAnchor): AnchorSample
}
export interface NativeComponent {
  readonly object: T.Object3D
  update?(frame: LayerFrame): void
  dispose(): void
}
type Links = { readonly dependsOn?: readonly (string | LayerAnchor)[] }
export interface NativeLayer extends Links {
  readonly kind: 'native'
  create(context: {
    readonly seed: number
    readonly renderer?: T.WebGPURenderer
    readonly camera?: T.Camera
    readonly params: Readonly<Record<string, number>>
  }): NativeComponent
}
export interface RibbonLayer extends AnchorRibbonOptions {
  readonly kind: 'ribbon'
  readonly source: LayerAnchor
}
export type MeshInputs = Readonly<Record<string, number | readonly number[]>>
export interface MeshProgram {
  createMeshMaterial(): {
    readonly material: T.Material
    update(time: number, inputs?: MeshInputs): void
    dispose(): void
  }
}
export interface MeshLayer extends Links {
  readonly kind: 'mesh' | 'instances'
  readonly geometry: GeometrySource
  readonly material: T.Material | MeshProgram
  readonly motion?: MotionDefinition
  readonly count: number
  readonly inputs?: (frame: LayerFrame) => MeshInputs
  readonly renderOrder?: number
  readonly frustumCulled?: boolean
}
export type EffectLayer = MeshLayer | RibbonLayer | NativeLayer
export interface SimulationModule extends CompositeSimulation {
  readonly prepare: typeof prepareSimulation
  readonly anchors?: Readonly<Record<string, LayerAnchor>>
  readonly parameters?: (frame: LayerFrame) => Record<string, Value>
}
export interface LayerPlan {
  readonly id: string
  readonly layer: EffectLayer
  readonly dependsOn: readonly (LayerAnchor | string)[]
  readonly instances: number | null
}
export interface AuthoredEffect extends EffectTiming {
  readonly order: readonly LayerPlan[]
  readonly simulation?: SimulationModule
}
export type EffectSource = Omit<EffectTiming, 'id'> & { readonly id?: string } & (
    | { readonly create: NativeLayer['create']; readonly layers?: never; readonly simulation?: never }
    | {
        readonly layers: Readonly<Record<string, EffectLayer>>
        readonly simulation?: SimulationModule
        readonly create?: never
      }
  )
type MeshOptions = Omit<MeshLayer, 'kind' | 'count'>
export function mesh(options: MeshOptions): MeshLayer {
  return { ...options, kind: 'mesh', count: 1 }
}
export function instances(options: MeshOptions & { count: number }): MeshLayer {
  return { ...options, kind: 'instances' }
}
export function native(options: Omit<NativeLayer, 'kind'>): NativeLayer {
  return { ...options, kind: 'native' }
}
export function ribbon(options: Omit<RibbonLayer, 'kind'>): RibbonLayer {
  return { ...options, kind: 'ribbon' }
}

export function defineEffect(source: EffectSource): AuthoredEffect {
  const { simulation, create, id = 'effect' } = source
  check(
    !('create' in source) || (!('layers' in source) && !('simulation' in source)),
    '/create',
    'choose create or layers',
  )
  const layers = create === undefined ? source.layers : { main: native({ create }) }
  if (simulation)
    check(
      typeof simulation.prepare === 'function',
      '/simulation',
      'use simulation() to attach a particle simulation',
    )
  const clock = timing(
    { id, duration: source.duration, params: source.params, timeline: source.timeline },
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
  return Object.freeze({ ...clock, order: Object.freeze([...order]), simulation })
}
