import type { EffectDefinition, Vec3 } from '../types.ts'

/** Metres in a right-handed, Y-up world. Geometry is copied at the snapshot boundary. */
export interface PlaneSurface {
  readonly kind: 'plane'
  readonly origin?: Vec3
  readonly normal?: Vec3
}
export interface HeightfieldSurface {
  readonly kind: 'heightfield'
  readonly origin: Vec3
  readonly spacing: readonly [number, number]
  readonly width: number
  readonly depth: number
  /** Rows along +Z, columns along +X. Y offsets relative to origin. */
  readonly heights: readonly number[]
}
export interface MeshSurface {
  readonly kind: 'mesh'
  readonly positions: readonly Vec3[]
  readonly indices?: readonly number[]
  readonly normals?: readonly Vec3[]
}
/** Typed arrays are accepted from CPU providers. Authored effects use JSON arrays. */
export type SurfaceBuffer = readonly number[] | Float32Array | Float64Array
export interface DistanceVolume {
  readonly kind: 'sdf'
  readonly shape: 'volume'
  /** World position of voxel (0,0,0), followed by the spacing between samples. */
  readonly origin: Vec3
  readonly spacing: Vec3
  readonly dimensions: Vec3
  /** Metres, negative inside. X varies fastest, then Y, then Z. */
  readonly distances: SurfaceBuffer
}
export type SdfSurface =
  | DistanceVolume
  | { readonly kind: 'sdf'; readonly shape: 'sphere'; readonly center: Vec3; readonly radius: number }
  | { readonly kind: 'sdf'; readonly shape: 'box'; readonly center: Vec3; readonly halfSize: Vec3 }
export interface DepthSurface {
  readonly kind: 'depth'
  readonly width: number
  readonly height: number
  /** Normalized [0,1] device depth sampled at pixel centres. */
  readonly depth: SurfaceBuffer
  /** Column-major worldFromClip matrix for the same frame. */
  readonly inverseViewProjection: SurfaceBuffer
  readonly clipSpace?: 'webgpu' | 'webgl'
  readonly rowOrigin?: 'top-left' | 'bottom-left'
  /** A reversed projection already accounts for reversed depth. */
  readonly reversed?: boolean
  /** Defaults to 1, or 0 for reversed depth. Null keeps all samples. */
  readonly clearDepth?: number | null
  readonly stride?: number
  /** Maximum world-space edge length when connecting neighbouring pixels. */
  readonly maxEdge?: number
}
export interface HostSurface {
  readonly kind: 'host'
  /** Evaluate at requested simulation times. Otherwise capture once at play start. */
  readonly dynamic?: boolean
}
export type SurfaceGeometry = PlaneSurface | HeightfieldSurface | MeshSurface | SdfSurface | DepthSurface
export type SurfaceDefinition = SurfaceGeometry | HostSurface
export type SurfaceDefinitions = Record<string, SurfaceDefinition>
export type SurfaceProvider = (time: number) => SurfaceGeometry
export type SurfaceBindings = Readonly<Record<string, SurfaceProvider>>
export interface SurfacePlan {
  readonly definitions: Readonly<SurfaceDefinitions>
}

type Definitions<D extends EffectDefinition> = NonNullable<D['surfaces']>
type HostNames<S> = { [K in keyof S]: S[K] extends HostSurface ? K : never }[keyof S] & string
export type SurfaceOptions<D extends EffectDefinition = EffectDefinition> =
  string extends keyof Definitions<D>
    ? { surfaces?: SurfaceBindings }
    : [HostNames<Definitions<D>>] extends [never]
      ? { surfaces?: Record<string, never> }
      : { surfaces: Readonly<Record<HostNames<Definitions<D>>, SurfaceProvider>> }

export interface DistanceSample {
  readonly distance: number
  readonly normal: Vec3
}
export interface SurfacePoint {
  readonly position: Vec3
  readonly normal: Vec3
  /** Zero-based triangle in original index order, including skipped zero-area faces. */
  readonly triangle?: number
}
export interface SurfaceHit extends SurfacePoint {
  /** Segment parameter in [0,1]. */
  readonly fraction: number
}
export interface SurfaceView {
  readonly time: number
  /** Signed distance on planes and SDFs. Undefined outside the field or on an unsigned receiver. */
  distance(name: string, position: Vec3): DistanceSample | undefined
  /** Highest point over the specified XZ coordinates, if present. */
  height(name: string, x: number, z: number): SurfacePoint | undefined
  sample(name: string, seed: number, index?: number): SurfacePoint
  sweep(name: string, from: Vec3, to: Vec3): SurfaceHit | undefined
}
export interface SurfaceRuntime {
  at(time: number): SurfaceView
  /** Sample a named receiver at two local play times in seconds. */
  interval(name: string, start: number, end: number, maxSurfaceSpeed?: number): SurfaceInterval
  dispose(): void
}

export interface MovingSurfacePoint extends SurfacePoint {
  /** Velocity of the material point in metres per second. */
  readonly surfaceVelocity: Vec3
  /** Barycentric weights in index order for a triangulated receiver. */
  readonly weights?: Vec3
  readonly side?: 1 | -1
}
export interface MovingSurfaceHit extends MovingSurfacePoint {
  /** Fraction of the query segment, relative to its supplied start. */
  readonly fraction: number
}
export interface SurfaceInterval {
  readonly discontinuous: boolean
  /** Cast through the remaining part of this interval, beginning at a normalized time in [0,1]. */
  sweep(from: Vec3, to: Vec3, start?: number): MovingSurfaceHit | undefined
  /** Transport a contact between normalized times. A new hit starts at its impact time. */
  follow(point: MovingSurfacePoint, start?: number, end?: number): MovingSurfacePoint | undefined
}
