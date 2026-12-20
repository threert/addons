import { Box3, Frustum, Matrix4, type Camera, type Vector3Like } from 'three/webgpu'
import type {
  BurstCell,
  BurstService,
  BurstServiceProfile,
} from '../../../../src/webgpu/burst-service/index.ts'

/** Budgets are shared by both kinds of impacts. Use a dedicated runtime or
 * include the rest of the scene's play demand in its maxPlays. */
export const impactProfile = {
  cellSize: 1,
  maxCells: 12,
  maxPending: 64,
  idleSeconds: 0.075,
  effects: {
    ImpactSteel: { signal: 'hit', position: 'point', seed: 0xa15e, maxActivations: 8 },
    ImpactStep: { signal: 'hit', position: 'point', seed: 0xc17b, maxActivations: 8 },
  },
} as const satisfies BurstServiceProfile

export const impactRuntimeOptions = {
  maxPlays: impactProfile.maxCells,
  pool: { mode: 'required', maxActivations: 8 },
} as const
export type ImpactKind = keyof typeof impactProfile.effects
export interface Contact {
  /** Stable per occurrence. A second strike on the same target needs a new ID. */
  id: string
  point: Vector3Like
  normal: Vector3Like
  /** Absolute seconds on service.time. Omit for an immediate hit. */
  time?: number
  importance?: number
}

export function emitImpact(service: BurstService, effect: ImpactKind, contact: Contact) {
  const { point, normal, id, time, importance } = contact
  const length = Math.hypot(normal.x, normal.y, normal.z)
  if (!Number.isFinite(length) || length === 0)
    throw new RangeError('Expected a nonzero finite contact normal')
  return service.emit(effect, {
    id,
    time,
    importance: importance ?? (effect === 'ImpactSteel' ? 2 : 1),
    data: {
      point: [point.x, point.y, point.z],
      normal: [normal.x / length, normal.y / length, normal.z / length],
    },
  })
}

/** These conservative world-space margins include the entire particle
 * flight, gravity and projected size of the two authored effects. Recheck
 * them after editing any of those properties. Keep unknown effects visible. */
export const impactMargins = { ImpactSteel: 4, ImpactStep: 2 } as const

/** Snapshot the active camera after its projection/pose update. The mask
 * skips whole draws. The service still advances invisible tails. */
export function visibleImpacts(camera: Camera, cellSize: number = impactProfile.cellSize) {
  if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Expected a positive finite cellSize')
  camera.updateWorldMatrix(true, false)
  const view = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const frustum = new Frustum().setFromProjectionMatrix(view, camera.coordinateSystem, camera.reversedDepth)
  const bounds = new Box3()
  return ({ effect, cell }: Pick<BurstCell, 'effect' | 'cell'>) => {
    if (effect !== 'ImpactSteel' && effect !== 'ImpactStep') return true
    bounds.min.fromArray(cell).multiplyScalar(cellSize)
    bounds.max.copy(bounds.min).addScalar(cellSize)
    return frustum.intersectsBox(bounds.expandByScalar(impactMargins[effect]))
  }
}
