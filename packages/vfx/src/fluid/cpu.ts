import { advance, jacobiWeight, momentum, planFluid, type FluidStep } from './plan.ts'
import { createConfinement } from './vorticity.ts'
import type { CpuFluid, FluidOptions, FluidSource } from './types.ts'

function strength(source: FluidSource, x: number, y: number, z: number) {
  const [a, b, c] = source.position
  const r = Math.max(0, 1 - ((a - x) ** 2 + (b - y) ** 2 + (c - z) ** 2) / source.radius ** 2)
  return r * r
}

/** Reference integrator for small grids. Use world units for velocity and a
 * pressure impulse (pressure times dt / density) for the projection. */
export function createCpuFluid(options: FluidOptions): CpuFluid {
  const plan = planFluid(options)
  const {
    cells,
    min,
    resolution: [nx, ny, nz],
    spacing: h,
  } = plan
  const stride = [1, nx, nx * ny]
  const weights = h.map(d => 1 / (d * d))
  const state = new Float32Array(8 * cells),
    temp = new Float32Array(state.length)
  const solid = new Uint8Array(cells),
    divergence = new Float32Array(cells)
  let pressure = new Float32Array(cells),
    work = new Float32Array(cells),
    frame = 0

  // Zero normal flux at both ends of each row, including the low faces
  // stored by neighbouring cells. A negative index denotes solid exterior.
  function neighbour(i: number, k: number, sign: number) {
    const j = i + sign * stride[k]
    return (sign < 0 ? i : j) % (stride[k] * plan.resolution[k]) < stride[k] || solid[j] ? -1 : j
  }
  function centred(i: number, k: number) {
    const j = neighbour(i, k, -1)
    return 0.5 * ((neighbour(i, k, 1) < 0 ? 0 : state[8 * i + k]) + (j < 0 ? 0 : state[8 * j + k]))
  }
  const confinement = plan.vorticityConfinement ? createConfinement(plan, neighbour, centred) : undefined
  const reaction = plan.combustion
  const ignition = Math.fround(reaction?.ignitionTemperature ?? 0)
  function offset(speed: number, k: number, dt: number) {
    // One-cell solid barriers may never be skipped, even for large impulses.
    return Math.max(-0.95, Math.min(0.95, (-dt * speed) / h[k]))
  }
  function sample(i: number, k: number, x: number, y: number, z: number) {
    // Coordinates relative to cell i. Velocity components use different
    // staggered lattices so the corresponding face offset cancels out.
    const dx = Math.abs(x),
      dy = Math.abs(y),
      dz = Math.abs(z)
    let result = 0
    for (let n = 0; n < 8; n++) {
      const w = (n & 1 ? dx : 1 - dx) * (n & 2 ? dy : 1 - dy) * (n & 4 ? dz : 1 - dz)
      if (w === 0) continue
      let j = i
      if (n & 1) j = neighbour(j, 0, x < 0 ? -1 : 1)
      if (n & 2 && j >= 0) j = neighbour(j, 1, y < 0 ? -1 : 1)
      if (n & 4 && j >= 0) j = neighbour(j, 2, z < 0 ? -1 : 1)
      // A blocked tap copies the source cell for scalars (no-flux ghost).
      // Normal velocity on a solid face is exactly zero.
      if (k < 3 && (j < 0 || neighbour(j, k, 1) < 0)) continue
      result += w * state[(j < 0 ? i : j) * 8 + k]
    }
    return result
  }
  function inside(x: number, y: number, z: number, { obstacles }: FluidStep) {
    return obstacles.some(
      ({ min: a, max: b }) => x >= a[0] && x < b[0] && y >= a[1] && y < b[1] && z >= a[2] && z < b[2],
    )
  }
  function advect(input: FluidStep) {
    const { step: dt, decay, sources, wind } = input
    for (let z = 0, i = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++, i++) {
          solid[i] = Number(inside(x, y, z, input))
        }
    for (let z = 0, i = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++, i++) {
          const a = i * 8
          temp.fill(0, a, a + 8)
          if (solid[i]) {
            temp[a + 7] = 1
            continue
          }
          confinement?.capture(i)
          const px = min[0] + (x + 0.5) * h[0],
            py = min[1] + (y + 0.5) * h[1],
            pz = min[2] + (z + 0.5) * h[2]
          const u = centred(i, 0),
            v = centred(i, 1),
            w = centred(i, 2)
          const dx = offset(u, 0, dt),
            dy = offset(v, 1, dt),
            dz = offset(w, 2, dt)
          let density = 0,
            temperature = 0,
            emission = 0,
            fuelRate = 0
          for (const s of sources) {
            const m = strength(s, px, py, pz)
            density += (s.density ?? 0) * m
            temperature += (s.temperature ?? 0) * m
            emission += (s.emission ?? 0) * m
            if (reaction) fuelRate += (s.fuel ?? 0) * m
          }
          temp[a + 4] = Math.min(65504, sample(i, 4, dx, dy, dz) * decay[1] + density * dt)
          temp[a + 5] = Math.min(65504, sample(i, 5, dx, dy, dz) * decay[2] + temperature * dt)
          temp[a + 6] = Math.min(65504, sample(i, 6, dx, dy, dz) * decay[3] + emission * dt)
          if (reaction) {
            const fuel = Math.min(65504, sample(i, 3, dx, dy, dz) * input.fuelDecay + fuelRate * dt)
            const activity = ignition ? Math.min(1, Math.max(0, (temp[a + 5] - ignition) / ignition)) : 1
            const consumed = fuel * input.burn * activity
            temp[a + 3] = Math.max(0, fuel - consumed)
            temp[a + 4] = Math.min(65504, temp[a + 4] + consumed * reaction.smokeYield)
            temp[a + 5] = Math.min(65504, temp[a + 5] + consumed * reaction.heatYield)
            temp[a + 6] = Math.min(65504, temp[a + 6] + consumed * reaction.emissionYield)
          }
          for (let k = 0; k < 3; k++) {
            const j = neighbour(i, k, 1)
            if (j < 0) continue
            const speed = sample(
              i,
              k,
              offset(k === 0 ? state[a] : 0.5 * (u + centred(j, 0)), 0, dt),
              offset(k === 1 ? state[a + 1] : 0.5 * (v + centred(j, 1)), 1, dt),
              offset(k === 2 ? state[a + 2] : 0.5 * (w + centred(j, 2)), 2, dt),
            )
            let force = wind[k]
            if (k === 1)
              force +=
                0.5 *
                (plan.buoyancy * (state[a + 5] + state[j * 8 + 5]) -
                  plan.weight * (state[a + 4] + state[j * 8 + 4]))
            for (const s of sources)
              if (s.velocity) {
                force +=
                  s.velocity[k] *
                  strength(
                    s,
                    px + (k === 0 ? h[0] * 0.5 : 0),
                    py + (k === 1 ? h[1] * 0.5 : 0),
                    pz + (k === 2 ? h[2] * 0.5 : 0),
                  )
              }
            temp[a + k] = Math.min(
              plan.maxVelocity,
              Math.max(-plan.maxVelocity, speed * decay[0] + dt * force),
            )
          }
        }
  }

  function project() {
    pressure.fill(0)
    work.fill(0)
    for (let i = 0; i < cells; i++) {
      let div = 0
      for (let k = 0; k < 3; k++) {
        const j = neighbour(i, k, -1)
        div += (temp[i * 8 + k] - (j >= 0 ? temp[j * 8 + k] : 0)) / h[k]
      }
      divergence[i] = div
    }
    // Both buffers start at zero. work[i] holds this cell's previous
    // iterate, and no other cell reads it during this sweep.
    for (let n = 0; n < plan.pressureIterations; n++) {
      for (let i = 0; i < cells; i++) {
        if (solid[i]) {
          work[i] = 0
          continue
        }
        let sum = 0,
          diagonal = 0
        for (let k = 0; k < 3; k++)
          for (let sign = -1; sign <= 1; sign += 2) {
            const j = neighbour(i, k, sign)
            if (j >= 0) {
              sum += weights[k] * pressure[j]
              diagonal += weights[k]
            }
          }
        const current = pressure[i]
        work[i] =
          diagonal > 0
            ? current +
              jacobiWeight * ((sum - divergence[i]) / diagonal - current) +
              momentum * (current - work[i])
            : 0
      }
      const previous = pressure
      pressure = work
      work = previous
    }
    state.set(temp)
    for (let i = 0; i < cells; i++)
      if (!solid[i])
        for (let k = 0; k < 3; k++) {
          const j = neighbour(i, k, 1)
          if (j >= 0) state[8 * i + k] -= (pressure[j] - pressure[i]) / h[k]
        }
  }
  return {
    plan,
    get frame() {
      return frame
    },
    update(dt, inputs) {
      const job = advance(plan, frame, dt, inputs)
      for (let n = 0; n < job.substeps; n++) {
        advect(job)
        confinement?.apply(job.step, solid, temp)
        project()
      }
      if (job.substeps) frame++
      return { frame, substeps: job.substeps, dispatches: 0, uploadedBytes: 0 }
    },
    snapshot: () => ({
      frame,
      state: state.slice(),
      pressure: pressure.slice(),
      divergence: divergence.slice(),
    }),
    reset() {
      frame = 0
      state.fill(0)
      pressure.fill(0)
      divergence.fill(0)
    },
  }
}
