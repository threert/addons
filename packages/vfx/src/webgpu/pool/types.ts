import type * as T from 'three/webgpu'
import type { EmitterProfile, SurfaceBuffer, SurfaceRuntime, Vec3 } from '../../types.ts'
import type { MovingLayout } from '../../surfaces/device.ts'
import type { authored, LaunchFrame } from '../lifecycle/launch.ts'
import type { channelDelivery } from '../channels/step.ts'
import type { frameStep, FrameStep } from './frame.ts'
import type { history, WakeBatch } from './history.ts'
import type { GpuChannels, GpuChannelSubscription } from '../channels/types.ts'
import type { GpuParticleSdf, GpuParticleSpawn } from '../sampling/types.ts'
import type { hostPlane, PlaneValues } from '../../surfaces/static.ts'
import type { Provenance, provenanceKey } from '../../execution/provenance.ts'
import type { forcePose } from '../../execution/outputs.ts'
import type { attachment, PoolAttachment } from '../../execution/space.ts'
import type { trajectory, PoolTrajectory } from '../../execution/paths.ts'
import type { inputLayout, inputSnapshot, PoolInputLayout } from '../../execution/inputs.ts'
import type { AuthoredSnapshot } from '../../data/sharing.ts'
import type { TrajectoryFrame } from '../lifecycle/paths.ts'
import type { SpaceFrame } from '../lifecycle/space.ts'
import type { Behavior, ParticleContact } from '../../simulation/types.ts'
import type {
  Attribute,
  AttributeModule,
  DataType,
  EmitterData,
  FieldSource,
  FieldType,
  MaterialDataRead,
} from '../../data/types.ts'

export type GpuParticleAttribute = T.Node<'float'> | T.Node<'uint'> | T.Node<'vec3'> | T.Node<'vec4'>

/** Material inputs read the currently drawn record directly on the device.
 * Position includes the output offset. Size, tint and gain include their multipliers. */
export interface GpuParticleNodes {
  readonly [authored]?: {
    readonly sprite: T.Node<'vec4'>
    readonly style: T.Node<'vec4'>
    readonly launch: T.Node<'vec4'>
  }
  readonly position: T.Node<'vec3'>
  readonly velocity: T.Node<'vec3'>
  readonly normal: T.Node<'vec3'>
  readonly age: T.Node<'float'>
  /** Pool-wide time at the most recent completed tick. */
  readonly time: T.Node<'float'>
  readonly lifetime: T.Node<'float'>
  readonly size: T.Node<'float'>
  readonly tint: T.Node<'vec3'>
  readonly gain: T.Node<'float'>
  readonly batch: T.Node<'uint'>
  readonly index: T.Node<'uint'>
  readonly attributes: Readonly<Record<string, GpuParticleAttribute>>
  readonly inputs: Readonly<Record<string, GpuParticleAttribute>>
}

export interface GpuParticlePlane
  extends Pick<ParticleContact, 'response' | 'restitution' | 'friction' | 'once'> {
  /** The allowed half-space is dot(position, normalize(normal)) >= offset. */
  readonly normal: Vec3
  readonly offset?: number
}
export type GpuParticleDepth = Pick<ParticleContact, 'response' | 'restitution' | 'friction' | 'once'>
export interface GpuParticleMovingSurface extends MovingLayout, GpuParticleDepth {}
/** A borrowed single-sample WebGPU depth attachment and its matching camera.
 * The texture remains owned by the caller. Sample positions use a top-left origin. */
export interface GpuParticleDepthFrame {
  readonly texture: GPUTexture
  /** Column-major clipFromWorld with WebGPU's [0,1] depth convention. */
  readonly viewProjection: SurfaceBuffer
  readonly reversed?: boolean
  /** Defaults to 1, or 0 with reversed depth. Null includes the clear value. */
  readonly clearDepth?: number | null
  /** Skip reconstructed triangles spanning an edge longer than this many metres. */
  readonly maxEdge?: number
}
export type GpuParticleEventKind = 'birth' | 'contact' | 'death'
export interface GpuParticlePoolOptions {
  /** Borrowed registry, shared with independent pools on this device. */
  readonly gpuChannels?: GpuChannels
  readonly subscribe?: GpuChannelSubscription
  readonly source?: string
  readonly publish?: EmitterData['publish']
  /** Fixed mode updates at each simulation tick. Frame mode updates once on
   * positive elapsed play time, also on submissions shorter than one tick.
   * Native pools default to fixed, or frame when a channel registry is bound. */
  readonly updateMode?: EmitterData['updateMode']
  readonly [authored]?: EmitterProfile
  readonly [inputLayout]?: PoolInputLayout
  readonly [forcePose]?: boolean
  readonly [attachment]?: PoolAttachment
  readonly [trajectory]?: PoolTrajectory
  readonly [provenanceKey]?: Provenance
  readonly capacity: number
  /** Fixed simulation frequency in Hz. Defaults to 120. */
  readonly hz?: number
  /** A larger catch-up is rejected before consuming the pending commands. */
  readonly maxStepsPerUpdate?: number
  /** Number of queued batch ranges and kill commands. Defaults to 256. */
  readonly commandCapacity?: number
  readonly behaviors?: readonly Behavior[]
  readonly plane?: GpuParticlePlane
  /** An analytic receiver moving linearly between fixed ticks. Supply inputs.surfaces when stepping. */
  readonly movingSurface?: GpuParticleMovingSurface
  readonly [hostPlane]?: GpuParticleDepth
  readonly sdf?: GpuParticleSdf
  readonly spawn?: GpuParticleSpawn
  /** Visible surface sampled from inputs.depth. Mutually exclusive with plane. */
  readonly depth?: GpuParticleDepth
  readonly fieldTypes?: Readonly<Record<string, FieldType>>
  readonly fields?: readonly FieldSource[]
  readonly maxFields?: number
  readonly modules?: Record<string, AttributeModule>
  readonly use?: EmitterData['use']
  readonly attributes?: Record<string, Attribute>
  readonly outputs?: EmitterData['outputs']
  /** A packed vec4 evaluates four scalar expressions into one 16-byte storage slot. */
  readonly materialInputs?: Readonly<Record<string, MaterialDataRead>>
  /** Zero disables events. The default filter includes contacts only. */
  readonly eventCapacity?: number
  readonly events?: readonly GpuParticleEventKind[]
  /** The returned material is owned by the pool. Set positionNode to override billboarding. */
  readonly material?: (nodes: GpuParticleNodes) => T.NodeMaterial
}
export interface GpuParticleBurst {
  readonly [authored]?: LaunchFrame
  readonly count: number
  readonly position: Vec3
  readonly velocity: Vec3
  readonly lifetime: number | readonly [number, number]
  readonly seed?: number
  /** Uniform independent launch velocity variation between -spread and +spread, in m/s. */
  readonly spread?: number
  readonly size?: number
  readonly tint?: Vec3
  readonly gain?: number
}
export interface GpuParticleInputs {
  /** Borrowed for this submission. The caller owns the surface runtime. */
  readonly surfaces?: SurfaceRuntime
  readonly [inputSnapshot]?: AuthoredSnapshot
  readonly [hostPlane]?: PlaneValues
  readonly [attachment]?: SpaceFrame
  readonly [trajectory]?: TrajectoryFrame
  readonly [frameStep]?: FrameStep
  readonly [history]?: readonly WakeBatch[]
  readonly [channelDelivery]?: false | (() => void)
  readonly [authored]?: { readonly tint?: Vec3; readonly gain?: number }
  /** Required on each advancing update of a pool configured for depth. */
  readonly depth?: GpuParticleDepthFrame
  /** Replaces the pool's field list from this update onward. */
  readonly fields?: readonly FieldSource[]
  /** World positions for attraction targets, required on each advancing update. */
  readonly bindings?: Readonly<Record<string, Vec3>>
}

export interface GpuParticleEvent {
  readonly kind: GpuParticleEventKind
  readonly batch: number
  readonly index: number
  readonly time: number
  readonly age: number
  readonly lifetime: number
  readonly position: Vec3
  /** Incoming world velocity for contacts and contact-triggered deaths. */
  readonly velocity: Vec3
  readonly normal: Vec3
}
export interface GpuParticleStats {
  readonly frame: number
  readonly tick: number
  readonly steps: number
  readonly alive: number
  readonly requested: number
  readonly admitted: number
  readonly dropped: number
  readonly killed: number
  readonly expired: number
  readonly faults: number
  readonly contacts: number
  readonly eventCount: number
  readonly eventOverflow: number
}
export interface GpuParticleSubmission {
  /** One device-reserved batch, even when no pending messages matched. */
  readonly channelBatch?: number
  readonly frame: number
  readonly tick: number
  readonly steps: number
  readonly time: number
  readonly dispatches: number
  readonly uploadedBytes: number
  /** Changed table and host-channel words included in uploadedBytes. */
  readonly authoredBytes?: number
}
export interface GpuParticleBuffers {
  /** Tightly packed records in stable (batch,index) order. The live count is indirect[1]. */
  readonly particles: GPUBuffer
  /** Four u32 words at offset zero for drawIndirect. Remaining words hold counters. */
  readonly indirect: GPUBuffer
  /** 64-byte events, capped by eventCapacity. */
  readonly events: GPUBuffer
}

/** Byte offsets in a particle record. The first four vec4s are simulation data,
 * followed by identity (batch,index,birth tick,flags) and two material outputs.
 * The low eight bits of the fourth word are flags. In runtime-authored pools,
 * bits 8..27 store the birth offset in millionths of a tick. */
export interface GpuParticleLayout {
  readonly stride: number
  readonly positionAge: 0
  readonly velocityLifetime: 16
  readonly tintGain: 32
  readonly normalSize: 48
  readonly identity: 64
  readonly offsetSize: 80
  readonly outputTintGain: 96
  readonly attributes: Readonly<Record<string, { readonly offset: number; readonly type: DataType }>>
  readonly inputs: Readonly<Record<string, { readonly offset: number; readonly type: DataType | 'vec4' }>>
}

export interface GpuParticlePool {
  readonly capacity: number
  readonly hz: number
  readonly time: number
  readonly disposed: boolean
  readonly buffers: GpuParticleBuffers
  readonly layout: GpuParticleLayout
  /** Present when constructed with a Three.js WebGPURenderer. */
  readonly nodes?: GpuParticleNodes
  readonly mesh?: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  /** Schedule a batch. Its id and ordinal survive compaction. */
  emit(burst: GpuParticleBurst): number
  kill(batch: number): void
  killParticle(batch: number, index: number): void
  /** Advance old particles first, then append new particles at the current
   * completed tick. update(0) commits queued commands at the present tick. */
  update(dt: number, inputs?: GpuParticleInputs): GpuParticleSubmission
  /** Optional, asynchronous snapshots. No mapping is performed by update or draw. */
  readStats(): Promise<GpuParticleStats>
  /** Bounded events from the last submission. Concurrent GPU producers have
   * unspecified append order. Overflow retains the first reserved entries. */
  readEvents(): Promise<readonly GpuParticleEvent[]>
  /** Clear active and pending records, preserving the monotonic batch id sequence. */
  reset(): void
  /** Idempotent. A failing delegate raises AggregateError after all owners
   * have been visited. The first failure is available as cause. */
  dispose(): void
}

export interface ThreeParticlePool extends GpuParticlePool {
  readonly nodes: GpuParticleNodes
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
}
