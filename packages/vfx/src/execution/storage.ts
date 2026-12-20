import type { Provenance } from './provenance.ts'
import { historyWords } from './pool-motion.ts'
import type { PoolTrajectory } from './paths.ts'
import { spaceColumns, spaceWords, type PoolAttachment } from './space.ts'

export const width = 128
export const headerBytes = 64
export const eventBytes = 64
export const commandWords = 20
export const cameraWords = 36
export const fieldWords = 16

/** Rank, compacted event indices, tile subtotals and admission counter. */
export const routeBytes = (capacity: number) => 4 * (2 * capacity + Math.ceil(capacity / width) + 1)

interface Dimensions {
  capacity: number
  commandCapacity: number
  eventCapacity: number
  maxFields: number
  bindings: number
  attributes: number
  reads: number
  authored: boolean
  authoredInputs?: { readonly words: number; readonly batch: boolean }
  poseColumns?: number
  motionColumns?: number
  frame?: boolean
  attachment?: PoolAttachment
  trajectory?: PoolTrajectory
  wake?: boolean
  channels?: {
    readonly readWords: number
    readonly publishWords: number
    readonly rows: number
    readonly control?: boolean
  }
  depth: boolean
  ids?: Provenance
}

/** Shared buffer arithmetic for offline reservation and device allocation.
 * Profiles append appearance, roll and acceleration/atlas after any internal
 * event identities. The public columns and user attributes keep their offsets. */
export function poolStorage(d: Dimensions) {
  const { capacity, attributes, reads, ids } = d
  const batch = Number(!!d.authoredInputs?.batch)
  const stride =
    16 *
    (7 +
      attributes +
      reads +
      batch +
      (d.authored ? 3 : 0) +
      (d.poseColumns ?? 0) +
      (ids?.columns ?? 0) +
      Number(!!d.frame) +
      (d.motionColumns ?? 0) +
      (d.trajectory?.columns ?? 0) +
      spaceColumns(d.attachment, d.motionColumns))
  const rangeWords =
    (ids?.commandWords ?? (d.authored ? 32 : commandWords)) +
    batch * 4 +
    (d.attachment === 'oriented' ? 4 : 0)
  const groups = Math.ceil(capacity / width)
  const sizes = {
    particles: capacity * stride,
    scratch: capacity * stride,
    prefix: Math.max(4 * (capacity + groups), d.channels?.rows ? routeBytes(d.channels.rows) : 0),
    indirect: headerBytes,
    events:
      (eventBytes + 4 * (ids?.extraEventWords ?? 0)) * Math.max(1, d.eventCapacity) +
      4 * (d.channels?.publishWords ?? 0),
    input:
      4 *
      (16 +
        (d.frame && !d.channels?.control ? 4 : 0) +
        (d.depth ? cameraWords : 0) +
        spaceWords(d.attachment) +
        (d.trajectory?.words ?? 0) +
        d.bindings * 4 +
        d.maxFields * fieldWords +
        d.commandCapacity * (rangeWords + (d.wake ? historyWords : 0)) +
        (d.authoredInputs?.words ?? 0) +
        (d.channels?.readWords ?? 0)),
  }
  return { stride, rangeWords, groups, sizes }
}
