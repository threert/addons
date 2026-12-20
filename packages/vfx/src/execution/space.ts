import type { CompiledEmitter } from '../types.ts'

/** Private link from a compiled runtime layer to its device state. Child part
 * origins are points, while a directly bound socket can carry a full basis. */
export const attachment = Symbol('compiled local space')
export type PoolAttachment = 'origin' | 'socket' | 'oriented'

export function attachmentOf(layer: CompiledEmitter, movingOrigin?: string): PoolAttachment | undefined {
  if (layer.settings.space !== 'local' || layer.simulation?.spawn) return
  const source = layer.inputs?.position
  const direction = layer.inputs?.direction
  // A point-only binding uses the event direction. A full socket pose
  // replaces it, and the host can switch between the two on any tick.
  if (source && 'binding' in source && direction && 'event' in direction) return 'oriented'
  if (source && ('binding' in source || 'path' in source)) return 'socket'
  if (!source && movingOrigin && !layer.simulation?.path) return 'origin'
}

export function spaceWords(mode?: PoolAttachment) {
  return mode === 'origin' ? 8 : mode ? 32 : 0
}
export function spaceColumns(mode?: PoolAttachment, motionColumns = 0) {
  // The authored motion solver already preserves its unprojected trajectory.
  if (!mode) return 0
  if (mode === 'origin') return 1
  return (motionColumns ? 0 : 2) + Number(mode === 'oriented')
}
