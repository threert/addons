import { compileSurfaces, createSurfaces, type SurfaceProvider } from '../../src/index.ts'
import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { type Audit, check, near, read } from './audit.ts'

const plan = compileSurfaces({ wall: { kind: 'host', dynamic: true } })
const burst = { position: [0, 0, 0] as const, velocity: [0, 0, 0] as const, lifetime: 2, count: 16 }
const plane: SurfaceProvider = t => ({ kind: 'plane', origin: [3 * t, 20 * t - 1, 0] })
function receiver(kind: 'plane' | 'sphere' | 'box'): SurfaceProvider {
  if (kind === 'plane') return plane
  return t =>
    kind === 'sphere'
      ? { kind: 'sdf', shape: kind, center: [0, 20 * t - 1.25, 0], radius: 0.25 }
      : { kind: 'sdf', shape: kind, center: [0, 20 * t - 1.25, 0], halfSize: [0.5, 0.25, 1] }
}

export async function continuous(device: GPUDevice, audit: Audit) {
  const results = []
  for (const kind of ['plane', 'sphere', 'box'] as const) {
    for (const response of ['bounce', 'slide', 'rest', 'kill'] as const) {
      const pool = await createParticlePool(device, {
        capacity: 16,
        hz: 10,
        eventCapacity: 16,
        maxStepsPerUpdate: 5,
        movingSurface: { kind, surface: 'wall', response, restitution: 0.5, friction: 0.5 },
      })
      const wall = receiver(kind)
      const times: number[] = []
      const surfaces = createSurfaces(plan, {
        wall(t) {
          times.push(t)
          return wall(t)
        },
      })
      try {
        pool.emit(burst)
        audit.submit(pool, 0)
        const advance = audit.submit(pool, 0.235, { surfaces })
        check(advance.uploadedBytes === 64 + 2 * 48, 'expected two tick rows')
        check(times.join(',') === '0,0.1,0.2', 'unexpected provider sampling times ' + times)
        const events = await pool.readEvents()
        check(events.length === 16, 'missed crossing for ' + kind + ' ' + response)
        for (const impact of events) {
          near(impact.time, 0.05)
          near(impact.position[1], 0)
          near(impact.velocity[1], 0)
          near(impact.normal[1], 1)
        }
        const killed = response === 'kill'
        const row = await read(device, pool, killed ? 0 : 16)
        if (!killed) {
          const vx = kind === 'plane' ? (response === 'rest' ? 3 : 1.5) : 0
          const vy = response === 'bounce' ? 30 : 20
          near(row[0], vx * 0.15)
          near(row[1], vy * 0.15)
          near(row[4], vx)
          near(row[5], vy)
        }
        const paused = audit.submit(pool, 0)
        check(!paused.steps && times.length === 3, 'pause resampled a receiver')
        audit.submit(pool, 0.065, { surfaces })
        check(!(await pool.readEvents()).length, 'duplicate entry')
        if (!killed) near((await read(device, pool, 16))[1], (response === 'bounce' ? 30 : 20) * 0.25)
        results.push({ kind, response, events: events.length, bytes: advance.uploadedBytes })
      } finally {
        surfaces.dispose()
        pool.dispose()
      }
    }
  }
  const pool = await createParticlePool(device, {
    capacity: 3,
    hz: 10,
    eventCapacity: 3,
    movingSurface: { kind: 'plane', surface: 'wall', response: 'rest', maxSurfaceSpeed: 21 },
  })
  const surfaces = createSurfaces(plan, {
    wall: t => (t <= 0.1 ? plane(t) : { kind: 'plane', origin: [0, 500, 0] }),
  })
  const invalid = createSurfaces(plan, { wall: receiver('box') })
  try {
    pool.emit({ ...burst, count: 1 })
    pool.emit({ ...burst, count: 1, velocity: [0, 20, 0] })
    pool.emit({ ...burst, count: 1, position: [0, 250, 0] })
    audit.submit(pool, 0)
    let rejected = false
    try {
      pool.update(0.1, { surfaces: invalid })
    } catch (error) {
      rejected = String(error).includes('/surfaces/wall/kind')
    }
    check(rejected && pool.time === 0, 'receiver mismatch advanced the clock')
    audit.submit(pool, 0.1, { surfaces })
    const first = await read(device, pool, 3)
    near(first[1], 1)
    near(first[5], 20)
    check((await pool.readEvents()).length === 1, 'co-moving body reported a false hit')
    audit.submit(pool, 0.2, { surfaces })
    const last = await read(device, pool, 3)
    near(last[1], 1)
    near(last[5], 0)
    near(last[pool.layout.stride / 4 + 1], 6)
    near(last[pool.layout.stride / 2 + 1], 250)
    check(!(await pool.readEvents()).length, 'teleport produced a swept hit')
  } finally {
    surfaces.dispose()
    invalid.dispose()
    pool.dispose()
  }
  return results
}
