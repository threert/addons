import type { BurstSample, EffectDefinition, SimulationFrame, StepObserver, Value, Vec3 } from '../types.ts'
import type { MaterialComponents, MaterialVec4 } from '../material-types.ts'

import type {
  DataShape,
  DataValue,
  DataType,
  DataRead,
  FieldType,
  ParticleInput,
  Comparison,
} from './expressions.generated.ts'
export type * from './expressions.generated.ts'

export type DataRow<S extends DataShape = DataShape> = { readonly [K in keyof S]: DataValue<S[K]> }

export interface Channel {
  fields: DataShape
  capacity: number
  lifetime: number
  overflow: 'drop-oldest' | 'drop-newest' | 'error'
}
export interface ChannelInput<S extends DataShape = DataShape> {
  readonly source: string
  readonly id: string
  readonly time?: number
  readonly data: DataRow<S>
}
export interface ChannelMessage<S extends DataShape = DataShape> extends ChannelInput<S> {
  readonly time: number
}
export type Attribute = { [T in DataType]: { type: T; init: DataRead<T>; update?: DataRead<T> } }[DataType]
export type ParticlePort = 'gain' | 'tint' | 'offset' | 'size'
/** A bare type requires an argument. An explicit default makes the argument optional. */
export type ModuleParameter = DataType | { [T in DataType]: { type: T; default: DataValue<T> } }[DataType]
/** A named set of attribute programs compiled in the receiving emitter's scope.
 * Instances share declarations, never their mutable particle rows. */
export interface AttributeModule {
  parameters?: Record<string, ModuleParameter>
  attributes: Record<string, Attribute>
}
export interface ModuleUse {
  module: string
  /** Expressions resolve in the receiving emitter, before module-local renaming. */
  args?: Record<string, DataRead>
  /** Prepended directly to each local attribute name. */
  prefix?: string
  /** Explicit names override the prefix for the listed local attributes. */
  map?: Record<string, string>
}
export interface EmitterData {
  /** 'fixed' accumulates on the layer's simulation grid and previews any fractional interval. */
  updateMode?: 'frame' | 'fixed'
  use?: readonly ModuleUse[]
  attributes?: Record<string, Attribute>
  outputs?: { [K in ParticlePort]?: DataRead<K extends 'gain' | 'size' ? 'float' : 'vec3'> }
  /** Birth includes initialized attributes. Event messages sample the actual impact or death. */
  publish?: { on?: 'birth' | 'contact' | 'death'; channel: string; data: Record<string, DataRead> }
}
export interface DataDefinition {
  modules?: Record<string, AttributeModule>
  fields?: Record<string, FieldType>
  tables?: Record<string, DataShape>
  channels?: Record<string, Channel>
  emitters?: Record<string, EmitterData>
}

type Named<T> = Readonly<Record<string, T>>
export type MaterialDataRead =
  | { readonly type: DataType; readonly read: DataRead }
  | { readonly type: 'vec4'; readonly components: MaterialComponents }
export type MaterialRow = Named<Value | MaterialVec4>
/** Bound emitter, output, then material port. Native renderer bindings stay outside this map. */
export type MaterialDataBindings = Named<Named<Named<MaterialDataRead>>>
export interface DataReadScope extends Pick<DataDefinition, 'fields' | 'tables' | 'channels' | 'modules'> {
  attributes?: DataShape
}
/** Closed, typed IR. A module parameter has been replaced by the argument's checked IR. */
export type DataIR =
  | { readonly op: 'literal'; readonly type: DataType; readonly value: Value }
  | { readonly op: 'particle'; readonly type: DataType; readonly name: ParticleInput }
  | { readonly op: 'attribute'; readonly type: DataType; readonly name: string }
  | { readonly op: 'field'; readonly type: FieldType; readonly name: string; readonly at?: NumericIR }
  | {
      readonly op: 'table'
      readonly type: DataType
      readonly name: string
      readonly column: string
      readonly row: number | 'particle' | 'batch'
    }
  | {
      readonly op: 'channel'
      readonly type: DataType
      readonly name: string
      readonly column: string
      readonly source?: string
      readonly fallback: Value
    }
  | {
      readonly op:
        | 'float'
        | 'add'
        | 'sub'
        | 'mul'
        | 'div'
        | 'min'
        | 'max'
        | 'dot'
        | 'length'
        | 'normalize'
        | 'clamp'
        | 'mix'
        | 'smoothstep'
        | 'vec3'
        | 'component'
        | 'if'
      readonly type: DataType
      readonly args: readonly DataIR[]
    }
  | {
      readonly op: Comparison | 'and' | 'or' | 'not'
      readonly type: 'bool'
      readonly args: readonly DataIR[]
    }
export type NumericIR = Exclude<DataIR, { type: 'bool' }>

export interface FieldSource<T extends FieldType = FieldType> {
  readonly field: string
  readonly id: string
  readonly position: Vec3
  readonly radius: number
  readonly value: DataValue<T>
  readonly velocity?: Vec3
  readonly start?: number
  readonly end?: number
}
export interface FieldBounds {
  readonly min: Vec3
  readonly max: Vec3
}
export interface FieldRow {
  readonly id: string
  readonly center: Vec3
  readonly radius: number
  readonly value: Value
}
export interface DataInputs {
  readonly tables?: Readonly<Record<string, readonly DataRow[]>>
  readonly fields?: readonly FieldSource[]
}
type DataOf<D extends EffectDefinition> = NonNullable<D['data']>
type Tables<D extends EffectDefinition> = NonNullable<DataOf<D>['tables']>
type Channels<D extends EffectDefinition> = NonNullable<DataOf<D>['channels']>
type Fields<D extends EffectDefinition> = NonNullable<DataOf<D>['fields']>
type ChannelName<D extends EffectDefinition> = keyof Channels<D> & string
type TableName<D extends EffectDefinition> = keyof Tables<D> & string
type TypedField<D extends EffectDefinition> = [keyof Fields<D>] extends [never]
  ? FieldSource
  : { [K in keyof Fields<D> & string]: FieldSource<Fields<D>[K]> & { field: K } }[keyof Fields<D> & string]
type TypedTables<D extends EffectDefinition> = {
  readonly [K in TableName<D>]: readonly DataRow<Tables<D>[K]>[]
}
export type DataOptions<D extends EffectDefinition = EffectDefinition> =
  string extends TableName<D>
    ? { data?: DataInputs }
    : [TableName<D>] extends [never]
      ? { data?: { fields?: readonly TypedField<D>[]; tables?: Record<string, never> } }
      : { data: { tables: TypedTables<D>; fields?: readonly TypedField<D>[] } }
export type ChannelArgs<D extends EffectDefinition> = {
  [K in ChannelName<D>]: [channel: K, message: ChannelInput<Channels<D>[K]['fields']>]
}[ChannelName<D>]

export type DataPhase = 'init' | 'update' | 'publish' | 'output'
export interface DataAccess {
  readonly pointer: string
  readonly phase: DataPhase
  readonly kind: 'attribute' | 'channel' | 'field' | 'table' | 'particle'
  readonly lifetime: 'particle' | 'retained' | 'frame' | 'play'
  readonly mode: 'read' | 'write'
  readonly type: DataType
  readonly name: string
  readonly column?: string
  /** Select messages from this source before taking the latest value. */
  readonly source?: string
  readonly row?: number | 'particle' | 'batch'
  /** A field with an explicit sample point has no implicit dependence on the current position. */
  readonly explicitPosition?: true
}
export interface ParticleValues {
  readonly id: string
  readonly attributes: DataRow
  readonly gain: number
  readonly tint: Vec3
  readonly offset: Vec3
  readonly size: number
  readonly materials?: Readonly<Record<string, MaterialRow>>
}
export interface FieldView {
  sample(name: string, position: Vec3): Value
  select(name: string, bounds?: FieldBounds): readonly FieldRow[]
}
export interface DataFrame extends FieldView {
  readonly revision: number
  readonly time: number
  particle(burst: BurstSample, index: number, worldPosition?: Vec3): ParticleValues | undefined
}
export interface DataStats {
  readonly revision: number
  readonly particles: number
  readonly peakParticles: number
  readonly attributes: number
  readonly channelEntries: number
  readonly published: number
  readonly dropped: number
  readonly duplicates: number
  readonly expired: number
  readonly fieldSources: number
  readonly tableRows: number
  readonly disposed: boolean
}
export interface DataRuntime<D extends EffectDefinition = EffectDefinition> {
  readonly stats: DataStats
  send(...args: ChannelArgs<D>): boolean
  read<K extends ChannelName<D>>(channel: K): readonly ChannelMessage<Channels<D>[K]['fields']>[]
  table<K extends TableName<D>>(name: K): readonly DataRow<Tables<D>[K]>[]
  setFields(sources: readonly TypedField<D>[]): void
  /** Supply this observer to a manually driven simulation before advance().
   * VfxPlayer wires the two phases together automatically. */
  readonly beginSteps?: (time: number) => StepObserver
  advance(
    time: number,
    bursts: readonly BurstSample[],
    simulation?: SimulationFrame,
    parameters?: Named<Value>,
  ): DataFrame
  dispose(): void
}
