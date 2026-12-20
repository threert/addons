/** Match clocks and reservations. Omit stateless in auto to exercise the
 * public default without forcing a specific backend on a layer. */
export function settings(automatic: boolean) {
  const policy = { hz: 120, eventCapacity: 4096, maxActivations: 1 }
  return {
    maxPlays: 1,
    maxParticles: 65536,
    pool: automatic
      ? { ...policy, mode: 'auto' as const }
      : { ...policy, mode: 'required' as const, stateless: false },
  }
}

export const suites = {
  game: { side: 256, frames: 48, seeds: [773, 1031] },
  local: { side: 512, frames: 72, seeds: [73] },
}

export const infallTimes = [
  0.236, 0.289, 0.536, 0.733, 0.75, 0.8, 0.809, 0.816667, 0.875, 0.878, 0.925, 0.94, 0.984, 1, 1.05, 1.09,
  1.25, 1.299, 1.6,
]
