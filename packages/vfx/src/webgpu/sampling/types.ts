import type * as T from 'three/webgpu'
import type { DistanceVolume, SurfaceBuffer } from '../../surfaces/types.ts'
import type { ParticleContact, SurfaceSpawn } from '../../simulation/types.ts'
import type { Vec3 } from '../../types.ts'

/** Host allocations are shared across plays and runtimes on a single device.
 * The application owns the sampler and calls update before advancing consumers. */
interface DeviceSurface {
  readonly device: GPUDevice
  readonly texture: GPUTexture
  /** Total bytes reserved by this sampler. Excludes borrowed host resources. */
  readonly storageBytes: number
  readonly disposed: boolean
  dispose(): void
}

export type GpuSdfSource =
  | DistanceVolume
  | {
      /** Borrowed 3D r32float texture with TEXTURE_BINDING usage. */
      readonly texture: GPUTexture
      readonly origin: Vec3
      readonly spacing: Vec3
    }
export interface GpuSdfSurface extends DeviceSurface {
  readonly kind: 'sdf'
  readonly origin: Vec3
  readonly spacing: Vec3
  readonly dimensions: Vec3
  /** Replace samples of a sampler-owned texture, in X-fastest order. */
  update(distances: SurfaceBuffer): { uploadedBytes: number }
}
export interface GpuSkinSource {
  /** Borrowed host skeleton and world transform. Geometry is captured on creation. */
  readonly mesh: T.SkinnedMesh
  /** Optional borrowed STORAGE buffer of column-major boneWorld * inverseBind
   * matrices. Omitting this uses the current Three skeleton's palette. */
  readonly matrices?: GPUBuffer
}
export interface GpuSkinSurface extends DeviceSurface {
  readonly kind: 'skin'
  readonly triangles: number
  readonly vertices: number
  /** Submit skinning and rebuild the area distribution for subsequent launches. */
  update(): { uploadedBytes: number; dispatches: number; workgroups: number }
}

/** Primitive names select ordinary host play providers. Continuous receivers sample each fixed tick. */
export type GpuSurfaceBindings = Readonly<
  Record<string, GpuSkinSurface | GpuSdfSurface | import('../../surfaces/device.ts').MovingPrimitive>
>
export interface GpuParticleSdf
  extends Pick<ParticleContact, 'response' | 'friction' | 'restitution' | 'once'> {
  readonly surface: GpuSdfSurface
}
export interface GpuParticleSpawn extends Omit<SurfaceSpawn, 'surface'> {
  /** Replace the burst origin with one area-weighted world-space point per particle. */
  readonly surface: GpuSkinSurface
}
