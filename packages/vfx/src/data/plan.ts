import type { BurstSample, ParticlePose, Value, Vec3 } from '../types.ts'
import type {
  Channel,
  ChannelMessage,
  DataAccess,
  DataRow,
  DataShape,
  DataType,
  FieldType,
  FieldView,
  NumericIR,
  ParticlePort,
} from './types.ts'

export type Tables = Readonly<Record<string, readonly DataRow[]>>
export type Messages = Readonly<Record<string, readonly ChannelMessage[]>>
export interface Context {
  burst: BurstSample
  index: number
  position: Vec3
  pose?: Pick<ParticlePose, 'position' | 'velocity' | 'normal' | 'age' | 'life'>
  time: number
  delta: number
  fields: FieldView
  tables: Tables
  channels: Messages
  attributes: DataRow
}
export interface Reader {
  (state: Context): Value
  readonly ir: NumericIR
  readonly path: string
}
export type MaterialReader =
  | Reader
  | {
      readonly components: readonly (Reader | { readonly param: string; readonly path: string })[]
    }
export interface Assignment {
  readonly name: string
  readonly path: string
  readonly type: DataType
  readonly read: Reader
}
export interface EmitterPlan {
  readonly birthFields: boolean
  readonly needsPose: boolean
  readonly updateMode: 'frame' | 'fixed'
  readonly accesses: readonly DataAccess[]
  readonly init: readonly Assignment[]
  readonly update: readonly Assignment[]
  readonly outputs: Readonly<Partial<Record<ParticlePort, Reader>>>
  readonly materials?: Readonly<Record<string, Readonly<Record<string, MaterialReader>>>>
  readonly publish?: {
    readonly on: 'birth' | 'contact' | 'death'
    readonly channel: string
    readonly writes: readonly Assignment[]
  }
}
export interface DataPlan {
  readonly fields: Readonly<Record<string, FieldType>>
  readonly channels: Readonly<Record<string, Channel>>
  readonly tables: Readonly<Record<string, DataShape>>
  readonly emitters: Readonly<Record<string, EmitterPlan>>
  readonly accesses: readonly DataAccess[]
}
