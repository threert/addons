import type { FluidInputs, FluidOptions, FluidPlan, FluidSnapshot } from '../../src/fluid/index.ts'

export const options: FluidOptions = {
  format: 'threert.fluid/1',
  resolution: [15, 18, 11],
  min: [-1.5, -1.8, -1.65],
  max: [1.5, 1.8, 1.65],
  pressureIterations: 25,
  buoyancy: 2,
  weight: 0.03,
  obstacles: [{ min: [-0.1, -2, -2], max: [0.1, 2, 2] }],
}
export function pulse(frame: number): FluidInputs {
  return {
    sources: [
      {
        position: [-0.8 + 0.12 * Math.sin(frame * 0.19), -0.94 + 0.18 * Math.sin(frame * 0.23), 0.07],
        radius: 0.57,
        density: 3,
        temperature: 5,
        emission: 1.8,
        velocity: [6, 17, -2],
      },
    ],
  }
}

export function metrics(plan: FluidPlan, { state, divergence, pressure }: FluidSnapshot) {
  const {
    spacing: h,
    min,
    resolution: [nx, ny, nz],
  } = plan
  const stride = [1, nx, nx * ny]
  let pre = 0,
    post = 0,
    count = 0,
    blocked = 0,
    normal = 0,
    speed = 0,
    wrongSide = 0,
    wallGas = 0
  let density = 0,
    temperature = 0,
    emission = 0,
    xMoment = 0,
    yMoment = 0,
    zMoment = 0
  for (let z = 0, i = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++, i++) {
        const row = i * 8,
          coord = [x, y, z]
        if (!Number.isFinite(pressure[i] + divergence[i])) throw Error('non-finite pressure or divergence')
        const d = state[row + 4],
          t = state[row + 5],
          e = state[row + 6],
          solid = state[row + 7]
        if (!(d >= 0 && t >= 0 && e >= 0 && Math.max(d, t, e) <= 65504 && (solid === 0 || solid === 1)))
          throw Error('invalid transported scalar')
        let div = 0
        for (let k = 0; k < 3; k++) {
          const u = state[row + k]
          if (!Number.isFinite(u)) throw Error('non-finite velocity')
          if (solid || coord[k] + 1 === plan.resolution[k] || state[row + 8 * stride[k] + 7])
            normal = Math.max(normal, Math.abs(u))
          div += (u - (coord[k] ? state[row - 8 * stride[k] + k] : 0)) / h[k]
          speed = Math.max(speed, Math.abs(u))
        }
        if (solid) {
          blocked++
          wallGas += d + t + e
          continue
        }
        count++
        pre += divergence[i] ** 2
        post += div ** 2
        density += d
        temperature += t
        emission += e
        xMoment += d * (min[0] + h[0] * (x + 0.5))
        yMoment += d * (min[1] + h[1] * (y + 0.5))
        zMoment += d * (min[2] + h[2] * (z + 0.5))
        if (x >= nx / 2) wrongSide += d
      }
  const rms = (n: number) => Math.sqrt(n / Math.max(1, count))
  return {
    pre: rms(pre),
    post: rms(post),
    ratio: pre ? Math.sqrt(post / pre) : 0,
    speed,
    blocked,
    normal,
    wallGas,
    wrongSide,
    density,
    temperature,
    emission,
    centroid: [xMoment, yMoment, zMoment].map(x => (density ? x / density : 0)),
  }
}

export function compare(cpu: FluidSnapshot, gpu: FluidSnapshot) {
  const result = { state: 0, divergence: 0, pressure: 0 }
  if (cpu.frame !== gpu.frame) throw Error('mismatched frame')
  for (const key of ['state', 'divergence', 'pressure'] as const) {
    const a = cpu[key],
      b = gpu[key]
    if (a.length !== b.length) throw Error('wrong ' + key + ' length')
    for (let i = 0; i < a.length; i++) result[key] = Math.max(result[key], Math.abs(a[i] - b[i]))
  }
  return result
}
