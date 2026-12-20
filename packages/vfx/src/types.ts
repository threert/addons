import type { MaterialPlan, ScalarUnit } from './material-types.ts'
export type * from './material-types.ts'
import type { PathDefinition, PathSampler, WorldPose, WorldTransform } from './spatial/types.ts'
import type { SurfaceDefinitions, SurfaceOptions, SurfacePlan, SurfaceView } from './surfaces/types.ts'
import type {
  BehaviorDefinitions,
  EmitterSimulation,
  SimulationFrame,
  SimulationOptions,
  SimulationPlan,
} from './simulation/types.ts'
export type * from './spatial/types.ts'
export type * from './simulation/types.ts'
export type * from './surfaces/types.ts'
export type { OutputTransform, GainBinding } from './renderers/index.ts'
import type { DataDefinition, DataOptions, DataPlan, DataRuntime, DataFrame } from './data/index.ts'
export type { TrailProfile } from './trail.ts'
export type * from './data/types.ts'
export type { DataPlan } from './data/plan.ts'
import type { EmitterProfile, Curve, RGB } from './model.ts'
export type {
  EmitterProfile,
  Curve,
  RGB,
  Span,
  ParticleSort,
  MeshSelection,
  Output as ParticleOutput,
  Resources,
} from './model.ts'

export type Vec3 = readonly [number, number, number]
export type Point = Vec3 | { readonly x: number; readonly y: number; readonly z: number }
export type Value = number | Vec3
export type Slot = 'point3' | 'direction3' | 'color' | ScalarUnit
export type Parameter = import('./collection.generated.ts').ParameterDefinition & {
  readonly read: 'live' | 'once'
  /** Source when an instance has not overridden this parameter. */
  readonly global?: string
}
export type AnchorSource = { binding: string; offset?: Vec3 } | { path: string; at: number; offset?: Vec3 }
type Source = { param: string } | { event: string }
type Vector = Vec3 | Source | AnchorSource
type Scalar = number | Source | { linear: readonly (readonly [number, number])[] }
export type Input = Vector | Scalar
type Appearance = { tint?: Vector; gain?: Scalar }
type Placement = Appearance & { position?: Vector }
export interface LightProfile {
  color: RGB
  intensity: number
  radius: number
  offset?: RGB
  envelope?: { duration: number; loop?: boolean; duringTail?: 'hold' | 'continue'; curve: Curve }
}
/** For a beam, phase and normalized curves use distance along the entire path. */
export type BeamBinding =
  | number
  | Vec3
  | readonly [number, number, number, number]
  | { param: string }
  | { curve: Curve }
  | { particle: 'phase' }
/** A textured strip along a named path, sampled in world metres. */
export interface BeamSettings {
  readonly path: string
  readonly material: string
  readonly bindings?: Readonly<Record<string, BeamBinding>>
  /** Target subdivisions over the full path. Authored joints are always retained. */
  readonly segments?: number
  /** Expand towards the camera (default) or along the path's local +Y. */
  readonly facing?: 'camera' | 'path'
  /** One U repeat spans tileLength metres, or the whole path if omitted.
   * Offset is in repeats and scroll in repeats per second since the window opened. */
  readonly uv?: { readonly tileLength?: number; readonly offset?: number; readonly scroll?: number }
}
export type Layer =
  | {
      type: 'emitter'
      simulation?: EmitterSimulation
      inputs?: Placement & { direction?: Vector }
      settings: EmitterProfile
    }
  | { type: 'light'; inputs?: Placement; settings: LightProfile }
  | {
      type: 'ribbon'
      settings?: never
      inputs: Appearance & { from: Vector; to: Vector; width: Scalar; progress?: never }
    }
  | {
      type: 'ribbon'
      settings: BeamSettings
      inputs: Appearance & { width: Scalar; progress?: Scalar; from?: never; to?: never }
    }
  | {
      type: 'arc'
      inputs: Appearance & {
        from: Vector
        to: Vector
        width?: Scalar
        forks?: Scalar
        progress?: Scalar
        heat?: Scalar
      }
      settings?: { shape?: 'wire' | 'column'; links?: boolean; surface?: string }
    }
  | {
      type: 'mesh'
      inputs?: Placement & { scale?: Scalar; focus?: Scalar }
      settings?: { shape?: 'orb' | 'ring' | 'reticle'; offset?: Vec3; surface?: string }
    }
type Timing = { layer: string; on?: string; start?: number }
type End = { duration?: number; until?: never } | { duration?: never; until: string }
export type BurstTrack = Timing & { kind: 'burst'; count: number } & (
    | { every?: never; duration?: never; until?: never }
    | ({ every: number } & End)
  )
export type WindowTrack = Timing & { kind: 'window'; tail?: number } & End
export type Track = BurstTrack | WindowTrack
export type Signal = Record<string, Slot>
/** A part owns its child clock. The referenced effect can also be played on its own. */
export interface EffectPart {
  effect: string
  /** Explicit parent signal to child signal mapping. */
  signals?: Record<string, string>
  on?: string
  start?: number
  until?: string | readonly string[]
  stop?: StopMode
  maxTail?: number
  origin?: Vector
  bindings?: Record<string, Vector>
  parameters?: Record<string, Value | Source>
}
export interface CompiledPart {
  readonly key: string
  readonly rule: EffectPart
  readonly program: EffectProgram
  readonly startUs: number
  readonly maxTailUs: number
  readonly until: readonly string[]
}
interface DefinitionFields {
  id: string
  duration?: number
  params?: Record<string, Parameter>
  bindings?: Record<string, { type: 'point3'; space: 'world'; missing: 'freeze' | 'drain' | 'kill' }>
  signals?: Record<string, Signal>
  layers?: Record<string, Layer>
  timeline?: Record<string, Track>
  parts?: Record<string, EffectPart>
  finish?: 'idle' | 'manual'
  data?: DataDefinition
  paths?: Record<string, PathDefinition>
  behaviors?: BehaviorDefinitions
  surfaces?: SurfaceDefinitions
}
export type EffectDefinition = DefinitionFields &
  ({ layers: Record<string, Layer>; timeline: Record<string, Track> } | { parts: Record<string, EffectPart> })
export interface TrackBudget {
  readonly batches: number
  readonly particles: number
}
export interface Dependencies {
  readonly materials: readonly string[]
  readonly meshes: readonly string[]
  readonly fields: readonly string[]
}
export type CompiledEmitter = Extract<Layer, { type: 'emitter' }> & {
  readonly maxLife: number
  readonly salt: number
}
export type CompiledLayer = Exclude<Layer, { type: 'emitter' }> | CompiledEmitter
export interface CompiledTrack {
  readonly key: string
  readonly rule: Track
  readonly startUs: number
  readonly lifeUs: number
  readonly periodUs: number
  readonly durationUs: number
  readonly tailUs: number
}
export interface EffectProgram<D extends EffectDefinition = EffectDefinition> {
  readonly definition: D
  readonly layers: Readonly<Record<string, CompiledLayer>>
  readonly materialPlan?: MaterialPlan
  readonly data?: DataPlan
  readonly simulation?: SimulationPlan
  readonly surfaces?: SurfacePlan
  readonly parts: Readonly<Record<string, CompiledPart>>
  readonly forwarded: Readonly<Record<string, readonly string[]>>
  readonly partStarts: readonly CompiledPart[]
  readonly partListeners: Readonly<Record<string, readonly CompiledPart[]>>
  readonly tracks: Readonly<Record<string, CompiledTrack>>
  readonly start: readonly CompiledTrack[]
  readonly listeners: Readonly<Record<string, readonly CompiledTrack[]>>
  readonly closing: Readonly<Record<string, readonly string[]>>
  readonly durationUs: number
  readonly resources: Dependencies
  readonly bounds: Readonly<Record<string, TrackBudget>>
}
export type Binding = Point | WorldPose | (() => Point | WorldPose | null | undefined)
export type StopMode = 'drain' | 'kill'
export type EffectState = 'playing' | 'draining' | 'stopped' | 'disposed'
export interface EventInfo {
  id: string
  time?: number
  sourceEventId?: string
  data?: Record<string, number | Point>
}
type Names<D extends EffectDefinition> = keyof NonNullable<D['signals']> & string
type Items<T> = T extends Record<string, unknown> ? T[keyof T] : never
type Rule<D extends EffectDefinition> = Items<D['timeline']> | Items<D['parts']>
type RoutesOf<T> = T extends { signals: infer S } ? keyof S : never
type SignalName<C> = C extends readonly string[] ? C[number] : C
type CloseOf<T> = T extends { on: string; until: infer C } ? SignalName<C> : never
type Closers<D extends EffectDefinition> = CloseOf<Rule<D>>
type AutoOf<T> = T extends { on: string } ? never : T extends { until: infer C } ? SignalName<C> : never
type AutoClosers<D extends EffectDefinition> = AutoOf<Rule<D>>
type Fields<F> = { [P in keyof F]: F[P] extends ScalarUnit ? number : Point }
type Payload<S> = keyof S extends never ? { data?: Record<string, never> } : { data: Fields<S> }
type TypedInfo<D extends EffectDefinition, K extends Names<D>> = Pick<EventInfo, 'id' | 'time'> &
  (string extends Closers<D>
    ? Pick<EventInfo, 'sourceEventId'>
    : K extends Closers<D>
      ? K extends AutoClosers<D>
        ? { sourceEventId?: string }
        : { sourceEventId: string }
      : K extends RoutesOf<Items<D['parts']>>
        ? Pick<EventInfo, 'sourceEventId'>
        : { sourceEventId?: never }) &
  Payload<NonNullable<D['signals']>[K]>
export type EventArgs<D extends EffectDefinition> =
  string extends Names<D>
    ? [name: string, info: EventInfo]
    : { [K in Names<D>]: [name: K, info: TypedInfo<D, K>] }[Names<D>]

interface Sample {
  readonly id: string
  readonly eventId: string
  readonly layer: string
  readonly track: string
  readonly start: number
  readonly tint: Vec3
  readonly gain: number
}
/** Recent world anchors, newest first, sampled at an even interval in seconds. */
export interface AnchorHistory {
  readonly points: readonly Vec3[]
  readonly step: number
  readonly extent: number
}
export interface BurstSample extends Sample {
  readonly history?: AnchorHistory
  readonly transform?: WorldTransform
  readonly index: number
  readonly position: Vec3
  readonly direction?: Vec3
  readonly count: number
  readonly lifetime: number
  readonly end: number
}
export interface WindowSample extends Sample {
  readonly release: number | null
  readonly end: number | null
  readonly phase: 'live' | 'tail'
}
export interface RibbonSample extends WindowSample {
  readonly from: Vec3
  readonly to: Vec3
  readonly width: number
  /** Endpoint segment IDs. Changes invalidate a swept weapon history. */
  readonly segment?: string
  /** Present for path beams. During release the last live path stays frozen. */
  readonly path?: PathSampler
  readonly progress?: number
}
export interface ArcSample extends RibbonSample {
  readonly forks: number
  readonly progress: number
  readonly heat: number
}
export interface MeshSample extends WindowSample {
  readonly position: Vec3
  readonly scale: number
  readonly focus: number
}
export interface LightSample extends WindowSample {
  readonly position: Vec3
  readonly offset: Vec3
  readonly radius: number
}
export interface PartSample {
  readonly id: string
  readonly key: string
  readonly eventId: string
  readonly frame: EffectFrame
  readonly state: 'playing' | 'draining'
}
export interface EffectFrame {
  readonly parameters?: Readonly<Record<string, Value>>
  readonly data?: DataFrame
  readonly paths?: Readonly<Record<string, PathSampler>>
  readonly simulation?: SimulationFrame
  readonly surfaces?: SurfaceView
  readonly parts: readonly PartSample[]
  readonly time: number
  readonly bursts: readonly BurstSample[]
  readonly lights: readonly LightSample[]
  readonly ribbons: readonly RibbonSample[]
  readonly meshes: readonly MeshSample[]
  readonly arcs: readonly ArcSample[]
}
export interface EffectOutput {
  update(frame: EffectFrame): void
  dispose(): void
}
type Params<D extends EffectDefinition> = NonNullable<D['params']>
type ParamNames<D extends EffectDefinition> = keyof Params<D> & string
type ParamValue<P> = P extends { type: 'float' }
  ? number
  : P extends { type: 'color' | 'vec3' }
    ? Vec3
    : Value
export type ParameterArgs<D extends EffectDefinition> =
  string extends ParamNames<D>
    ? [name: string, value: Value]
    : {
        [K in ParamNames<D>]: Params<D>[K] extends { read: 'once' }
          ? never
          : [name: K, value: ParamValue<Params<D>[K]>]
      }[ParamNames<D>]
type BindingNames<D extends EffectDefinition> = keyof NonNullable<D['bindings']> & string
type BindingOptions<D extends EffectDefinition> =
  string extends BindingNames<D>
    ? { bindings?: Record<string, Binding> }
    : [BindingNames<D>] extends [never]
      ? { bindings?: Record<string, never> }
      : { bindings: Record<BindingNames<D>, Binding> }
export type PlayOptions<D extends EffectDefinition = EffectDefinition> = BindingOptions<D> &
  DataOptions<D> &
  SurfaceOptions<D> &
  SimulationOptions & {
    origin?: Vec3
    eventHistory?: number
    /** Concurrent host-scheduled occurrences per effect. Device event graphs
     * use the prepared per-producer eventCapacity and reject this override. */
    maxSubEmissions?: number
    parameters?: [ParamNames<D>] extends [never]
      ? Record<string, never>
      : { [K in ParamNames<D>]?: ParamValue<Params<D>[K]> }
    createOutput?: (program: EffectProgram<D>) => EffectOutput
  }
export type PlayArgs<D extends EffectDefinition> =
  Record<never, never> extends PlayOptions<D> ? [options?: PlayOptions<D>] : [options: PlayOptions<D>]
export interface EffectInstance<D extends EffectDefinition = EffectDefinition> {
  readonly program: EffectProgram<D>
  readonly time: number
  readonly frame: EffectFrame
  readonly state: EffectState
  readonly eventStats: {
    readonly active: number
    readonly retained: number
    readonly evicted: number
    readonly capacity: number
  }
  /** Host event scheduler counts. Device events are counted in the pool. */
  readonly subEmissions: {
    readonly active: number
    readonly peak: number
    readonly admitted: number
    readonly dropped: number
    readonly capacity: number
  }
  readonly hasWork: boolean
  readonly data?: DataRuntime<D>
  sendEvent(...args: EventArgs<D>): boolean
  setParameter(...args: ParameterArgs<D>): void
  resetParameter(name: ParameterArgs<D>[0]): void
  stop(mode?: StopMode, maxTail?: number): void
  dispose(): void
}
