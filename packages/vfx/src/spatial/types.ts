import type { Point, Vec3 } from '../types.ts'

/** Quaternion components in (x,y,z,w) order. */
export type Quat = readonly [number, number, number, number]

/** Host binding. Translation is in metres. A missing rotation or scale is identity. */
export interface WorldPose {
  readonly position: Point
  readonly rotation?: Quat
  readonly scale?: Point | number
  /** Optional exact world matrix columns for hierarchies with shear. */
  readonly basis?: readonly [Vec3, Vec3, Vec3]
  /** Change this non-negative integer when movement is discontinuous. */
  readonly segment?: number
}

/** A checked, detached binding snapshot. */
export interface WorldTransform {
  readonly position: Vec3
  readonly rotation: Quat
  readonly scale: Vec3
  readonly basis?: readonly [Vec3, Vec3, Vec3]
  readonly segment?: number
}

/** A constant world position or a named world binding with a pose-local offset. */
export type PathPoint = Vec3 | { readonly binding: string; readonly offset?: Vec3 }

/** A segment starts at the previous endpoint. Cubic controls are absolute points. */
export type SplineSegment = { readonly to: PathPoint } & (
  | { readonly kind: 'line'; readonly controls?: never }
  | { readonly kind: 'bezier'; readonly controls: readonly [PathPoint, PathPoint] }
)

export type PathDefinition = {
  readonly from: PathPoint
  /** Preferred world +Y at the first sample. Defaults to [0,1,0]. */
  readonly up?: Vec3
  /** Interpret sample(t) as a fraction of total length. Defaults to false. */
  readonly arcLength?: boolean
} & (
  | SplineSegment
  | {
      readonly kind: 'spline'
      readonly segments: readonly SplineSegment[]
      /** Append a line back to the start if necessary and match the frame at the seam. */
      readonly closed?: boolean
    }
)

/** Orthonormal right-handed basis in world space. Local +X follows the curve. */
export interface PathFrame {
  readonly position: Vec3
  readonly tangent: Vec3
  readonly normal: Vec3
  readonly binormal: Vec3
  readonly rotation: Quat
  /** Underlying parameter. Each nonempty spline segment gets equal parameter time. */
  readonly t: number
  /** Centreline distance from the start in metres, independent of the offset. */
  readonly distance: number
}

/** Immutable path for one tick. Samples are independent of call order. */
export interface PathSampler {
  readonly from: Vec3
  readonly to: Vec3
  readonly length: number
  /** Cumulative distances, including both endpoints. Empty spans are omitted. */
  readonly segmentDistances?: readonly number[]
  readonly closed?: boolean
  sample(t: number, offset?: Vec3): PathFrame
  sampleDistance(m: number, offset?: Vec3): PathFrame
}
