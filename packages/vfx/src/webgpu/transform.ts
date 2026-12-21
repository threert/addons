import { check } from '../error.ts'
import type { RenderPlay } from './contracts.ts'

export function checkTransform(play: Partial<RenderPlay>) {
  if (play.slot !== undefined)
    check(Number.isSafeInteger(play.slot) && play.slot >= 0, '/plays/slot', 'expected a nonnegative integer')
  if (play.seed !== undefined)
    check(
      Number.isInteger(play.seed) && play.seed >= 0 && play.seed <= 0xffff_ffff,
      '/plays/seed',
      'expected an unsigned 32-bit seed',
    )
  if (play.priority !== undefined)
    check(Number.isFinite(play.priority), '/plays/priority', 'expected a finite priority')
  if (play.scale !== undefined)
    check(
      Number.isFinite(play.scale) && Number.isFinite(Math.fround(play.scale)) && play.scale > 0,
      '/plays/scale',
      'expected a positive scale',
    )
  const q = play.quaternion
  if (q !== undefined)
    check(
      Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.abs(Math.hypot(...q) - 1) < 1e-5,
      '/plays/quaternion',
      'expected a unit quaternion',
    )
}
