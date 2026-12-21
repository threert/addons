import type { FluidPlan } from './types.ts'

/** Vorticity confinement for the staggered velocity grid. Blocked neighbours
 * reuse the central value so walls do not invent a gradient of curl magnitude. */
export function createConfinement(
  plan: FluidPlan,
  neighbour: (i: number, axis: number, sign: number) => number,
  centred: (i: number, axis: number) => number,
) {
  const curl = new Float32Array(4 * plan.cells)
  const h = Math.min(...plan.spacing)
  const half = plan.spacing.map(d => 0.5 / d)

  function derivative(i: number, axis: number, component: number) {
    const a = neighbour(i, axis, -1)
    const b = neighbour(i, axis, 1)
    return half[axis] * (centred(b < 0 ? i : b, component) - centred(a < 0 ? i : a, component))
  }

  function capture(i: number) {
    const x = derivative(i, 1, 2) - derivative(i, 2, 1)
    const y = derivative(i, 2, 0) - derivative(i, 0, 2)
    const z = derivative(i, 0, 1) - derivative(i, 1, 0)
    const a = 4 * i
    curl[a] = x
    curl[a + 1] = y
    curl[a + 2] = z
    curl[a + 3] = Math.hypot(x, y, z)
  }

  function gradient(i: number, axis: number) {
    const a = neighbour(i, axis, -1)
    const b = neighbour(i, axis, 1)
    return h * half[axis] * (curl[4 * (b < 0 ? i : b) + 3] - curl[4 * (a < 0 ? i : a) + 3])
  }

  function apply(dt: number, solid: Uint8Array, state: Float32Array) {
    // Cap impulse growth per substep. Once the curls are known only their
    // magnitudes are needed by neighbours, so xyz can store the impulse.
    const scale = h * Math.min(0.5, plan.vorticityConfinement * dt)
    for (let i = 0; i < plan.cells; i++) {
      if (solid[i]) continue
      const a = 4 * i
      const x = gradient(i, 0),
        y = gradient(i, 1),
        z = gradient(i, 2)
      const factor = scale / Math.max(Math.hypot(x, y, z), 1e-4 * Math.max(1, curl[a + 3]))
      const u = curl[a],
        v = curl[a + 1],
        w = curl[a + 2]
      curl[a] = (y * w - z * v) * factor
      curl[a + 1] = (z * u - x * w) * factor
      curl[a + 2] = (x * v - y * u) * factor
    }
    for (let i = 0; i < plan.cells; i++) {
      if (solid[i]) continue
      for (let k = 0; k < 3; k++) {
        const j = neighbour(i, k, 1)
        if (j < 0) continue
        const face = 8 * i + k
        const speed = state[face] + 0.5 * (curl[4 * i + k] + curl[4 * j + k])
        state[face] = Math.max(-plan.maxVelocity, Math.min(plan.maxVelocity, speed))
      }
    }
  }

  return { capture, apply }
}
