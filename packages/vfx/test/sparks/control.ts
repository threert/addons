import type { Vec3 } from '../../src/types.ts'

export const capacity = 4096,
  hz = 120
export const left: Vec3 = [-1.6, 0.2, 59 / 120],
  right: Vec3 = [1.6, 0.2, 119 / 120]
export const wallShift = 0.2

/** All heads move at 2 m/s straight down -Z from a zero-thickness box.
 * Derive the expected impact independently from runtime output. */
export function expected(origin: Vec3, wall: number, batches: number) {
  const time = (origin[2] - wall) / 2
  const contacts = 4096 * batches,
    retained = Math.min(contacts, capacity)
  return {
    contacts,
    retained,
    overflow: contacts - retained,
    children: retained * 3,
    time,
    tick: Math.ceil(time * hz),
  }
}
