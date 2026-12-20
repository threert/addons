import type * as T from 'three/webgpu'
import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { type Audit, check, near, read } from './audit.ts'
import { burst } from './fixture.ts'

async function reject(fn: () => unknown, match: RegExp) {
  try {
    await fn()
  } catch (error) {
    check(match.test(String(error)), `Unexpected failure ${String(error)}`)
    return error
  }
  throw Error(`Expected failure ${match}`)
}

export async function lifecycle(renderer: T.WebGPURenderer, audit: Audit) {
  const before = audit.totals.created
  await reject(
    () =>
      createParticlePool(renderer, {
        capacity: 5,
        material() {
          throw Error('factory failed')
        },
      }),
    /factory failed/,
  )
  const device = GPUDevice.prototype,
    create = device.createBindGroup
  device.createBindGroup = function (desc) {
    if (desc.label === 'VFX pool | state') throw Error('binding interrupted')
    return create.call(this, desc)
  }
  try {
    await reject(() => createParticlePool(renderer, { capacity: 16 }), /binding interrupted/)
  } finally {
    device.createBindGroup = create
  }
  check(audit.totals.created >= before + 6 && !audit.live.size, 'Allocation failure leaked a buffer')

  const retiring = await createParticlePool(renderer, { capacity: 3 })
  const failure = Error('broken external release')
  retiring.mesh.material.addEventListener('dispose', () => {
    throw failure
  })
  const error = await reject(() => retiring.dispose(), /dispose/)
  check(
    error instanceof AggregateError && error.cause === failure && error.errors[0] === failure,
    'Disposal lost the original listener failure',
  )
  retiring.dispose()
  check(retiring.disposed && !audit.live.size, 'A throwing material stranded device resources')
  const pool = await createParticlePool(renderer, { capacity: 17, commandCapacity: 2, maxStepsPerUpdate: 60 })
  try {
    const b = pool.emit(burst(20))
    pool.killParticle(b, 7)
    await reject(() => pool.emit(burst(1)), /capacity/)
    await reject(() => pool.update(0.6), /steps/)
    await reject(
      () =>
        pool.update(0.1, { fields: [{ position: [0, 0, 0], radius: 0, id: 'a', field: 'none', value: 0 }] }),
      /field/,
    )
    const queue = GPUQueue.prototype,
      submit = queue.submit
    queue.submit = () => {
      throw Error('submit interrupted')
    }
    try {
      await reject(() => pool.update(0.1), /submit interrupted/)
    } finally {
      queue.submit = submit
    }
    check(pool.time === 0 && (await pool.readStats()).alive === 0, 'Failure consumed a command or time')
    audit.submit(pool, 0.1)
    const ok = await pool.readStats()
    check(
      ok.admitted === 17 && ok.requested === 19 && ok.dropped === 2 && ok.frame === 1 && ok.tick === 12,
      'Retry failed to reproduce the request',
    )
    pool.emit(burst(1))
    pool.reset()
    const fresh = pool.emit(burst(2))
    pool.kill(b)
    audit.submit(pool, 0)
    check(fresh > b && (await pool.readStats()).alive === 2, 'Reset reused a stale id')
    const pending = Promise.allSettled([pool.readStats()])
    pool.dispose()
    await pending
    pool.dispose()
    await reject(() => pool.update(0), /Disposed/)
    await reject(() => pool.readStats(), /Disposed/)
    await reject(() => pool.emit(burst(1)), /Disposed/)
    check(!audit.live.size, 'Disposal leaked a buffer')
    return { retried: ok.admitted, created: audit.totals.created - before, remaining: audit.live.size }
  } finally {
    pool.dispose()
  }
}

export async function fields(device: GPUDevice, audit: Audit) {
  const source = (value: number) => ({
    field: 'heat',
    id: 'one',
    position: [0, 0, 0] as const,
    value,
    radius: 1,
  })
  const pool = await createParticlePool(device, {
    capacity: 8,
    fieldTypes: { heat: 'float' },
    fields: [source(0.25)],
    materialInputs: { light: { read: { field: 'heat' }, type: 'float' } },
  })
  const slot = pool.layout.inputs.light.offset / 4
  try {
    pool.emit({ position: [0, 0, 0], velocity: [0, 0, 0], lifetime: 3, count: 1 })
    const initial = audit.submit(pool, 0)
    near((await read(device, pool, 1))[slot], 0.25)
    const queue = GPUQueue.prototype,
      submit = queue.submit
    queue.submit = () => {
      throw Error('interrupted after field upload')
    }
    try {
      await reject(() => pool.update(0.1, { fields: [source(0.875)] }), /interrupted/)
    } finally {
      queue.submit = submit
    }
    const restored = audit.submit(pool, 0.1)
    near((await read(device, pool, 1))[slot], 0.25)
    const steady = audit.submit(pool, 0.1)
    check(steady.uploadedBytes === 64 && restored.uploadedBytes === 128, 'Static source was retransmitted')
    audit.submit(pool, 0, { fields: [source(0.875)] })
    near((await read(device, pool, 1))[slot], 0.875)
    audit.submit(pool, 0, { fields: [] })
    near((await read(device, pool, 1))[slot], 0)
    return { initial: initial.uploadedBytes, restored: restored.uploadedBytes, steady: steady.uploadedBytes }
  } finally {
    pool.dispose()
  }
}

export async function overflow(device: GPUDevice, audit: Audit) {
  const pool = await createParticlePool(device, {
    capacity: 11,
    hz: 60,
    attributes: {
      value: {
        type: 'uint',
        init: 0xffffffff,
        update: {
          if: [
            { lt: [{ particle: 'index' }, 5] },
            { attribute: 'value' },
            {
              if: [
                { eq: [{ particle: 'index' }, 5] },
                { add: [{ attribute: 'value' }, 1] },
                { mul: [{ attribute: 'value' }, 2] },
              ],
            },
          ],
        },
      },
    },
  })
  try {
    const source = { count: 10, position: [0, 0, 0] as const, velocity: [0, 0, 0] as const, lifetime: 1 }
    pool.emit(source)
    audit.submit(pool, 0)
    audit.submit(pool, 0.25)
    const after = await pool.readStats()
    check(after.faults === 5 && after.alive === 5, 'Unsigned overflow or evaluation of an untaken branch')
    const rows = await read(device, pool, 5),
      bits = new Uint32Array(rows.buffer)
    for (let i = 0; i < 5; i++) {
      const at = (pool.layout.stride / 4) * i
      check(
        bits[at + 17] === i && bits[at + pool.layout.attributes.value.offset / 4] === 0xffffffff,
        'Unsigned input was rounded',
      )
    }
    pool.emit(source)
    audit.submit(pool, 0)
    const recovered = await pool.readStats()
    check(
      recovered.alive === 11 && recovered.admitted === 6 && recovered.dropped === 4,
      'Fault did not free a slot',
    )
    return { faults: after.faults, retained: after.alive, refilled: recovered.admitted }
  } finally {
    pool.dispose()
  }
}

export async function invalidBirths(device: GPUDevice, audit: Audit) {
  const pool = await createParticlePool(device, {
    capacity: 517,
    attributes: {
      key: {
        type: 'uint',
        init: {
          if: [
            { lt: [{ particle: 'index' }, 128] },
            { add: [{ particle: 'index' }, 0xffffffff] },
            { particle: 'index' },
          ],
        },
      },
    },
  })
  try {
    pool.emit(burst(1))
    audit.submit(pool, 0)
    const batch = pool.emit(burst(516))
    audit.submit(pool, 0)
    const stats = await pool.readStats()
    check(
      stats.alive === 390 && stats.admitted === 389 && stats.faults === 127 && stats.dropped === 127,
      'Bad initial attributes reached the draw or left holes',
    )
    const rows = await read(device, pool, 390),
      u = new Uint32Array(rows.buffer)
    for (let i = 1; i < 390; i++) {
      const first = (i * pool.layout.stride) / 4
      check(
        u[first + 16] === batch && u[first + 17] === (i === 1 ? 0 : i + 126),
        'Birth fault changed a retained ordinal',
      )
    }
    pool.emit(burst(1))
    audit.submit(pool, 0)
    check((await pool.readStats()).alive === 391, 'A reclaimed slot was inaccessible')
    return { faults: stats.faults, alive: stats.alive }
  } finally {
    pool.dispose()
  }
}
