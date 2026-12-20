import { check } from '../../error.ts'
import type { Vec3 } from '../../types.ts'
import { spaceWords, type PoolAttachment } from '../../execution/space.ts'

export interface SpacePose {
  readonly position: Vec3
  readonly useDirection?: boolean
  /** Three.js column-major basis, before emitter-local handedness conversion. */
  readonly basis: readonly number[]
}
export interface SpaceFrame {
  readonly previous: SpacePose
  readonly current: SpacePose
  readonly changed: boolean
}

export function writeSpace(
  mode: PoolAttachment | undefined,
  frame: SpaceFrame | undefined,
  f: Float32Array,
  start: number,
) {
  if (!mode) return 0
  check(frame, '/pool/attachment', 'expected a compiled particle frame')
  const words = spaceWords(mode)
  const put = (pose: SpacePose, at: number) => {
    f.set(pose.position, at)
    f[at + 3] = Number(frame.changed)
    if (mode !== 'origin')
      for (let i = 0; i < 3; i++) {
        const n = at + 4 + 4 * i
        const sign = i === 2 ? -1 : 1
        for (let k = 0; k < 3; k++) f[n + k] = sign * pose.basis[3 * i + k]
        f[n + 3] = Number(!i && !!pose.useDirection)
      }
  }
  put(frame.previous, start)
  put(frame.current, start + words / 2)
  return words
}
