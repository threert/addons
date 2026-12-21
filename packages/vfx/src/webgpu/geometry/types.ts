import type { BufferGeometry } from 'three/webgpu'

/** Play-local time and elapsed step in seconds. */
export interface GeometryFrame {
  readonly time: number
  readonly delta?: number
  readonly seed?: number
}

export type GeometryDefinition = {
  readonly kind: 'factory'
  /** Return a fresh mesh. The resolver owns the returned geometry. */
  readonly create: (initial: GeometryFrame) => BufferGeometry
} & (
  | { readonly shared?: boolean; readonly update?: never }
  | {
      readonly shared?: false
      /** With manual, an in-place callback owns dirty ranges, bounds and index validity.
       * New or replacement geometries always receive a complete layout check. */
      readonly updateMode?: 'auto' | 'manual'
      /** Edit attributes and indices in place, or return a new geometry for a different layout.
       * Supply updated normals for custom surfaces. The resolver refreshes bounds and uploads. */
      // biome-ignore lint/suspicious/noConfusingVoidType: In-place updaters infer void, and topology changes return a new mesh.
      readonly update: (geometry: BufferGeometry, frame: GeometryFrame) => BufferGeometry | void
    }
)

/** A native geometry is borrowed. Its lifetime and static attributes belong to its caller. */
export type GeometrySource = BufferGeometry | GeometryDefinition

export interface ResolvedGeometry {
  readonly geometry: BufferGeometry
  readonly ownership: 'shared' | 'private'
  readonly dynamic: boolean
  readonly disposed: boolean
  /** Assign the returned geometry to the mesh. A topology change can replace it. */
  update(frame: GeometryFrame): BufferGeometry
  dispose(): void
}

export interface GeometryCache {
  /** Number of distinct shared definitions with live handles. */
  readonly size: number
  readonly disposed: boolean
  resolve(source: GeometrySource, initial?: GeometryFrame): ResolvedGeometry
  /** Stop new acquisitions. Live handles keep their geometry until the final release. */
  dispose(): void
}
