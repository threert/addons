import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { type Audit, check, read } from './audit.ts'
import { bindings, burst, settings } from './fixture.ts'
import { Reference } from './cpu-model.ts'

export async function compare(device: GPUDevice, audit: Audit) {
  const options = settings(),
    ref = new Reference(options)
  const pool = await createParticlePool(device, options)
  check(!pool.nodes && !pool.mesh, 'A native pool should own no scene resources')
  const { stride, attributes, inputs } = pool.layout
  const unsigned = new Set([16, 17, 18, 19])
  for (const slot of [...Object.values(attributes), ...Object.values(inputs)])
    if (slot.type === 'uint') unsigned.add(slot.offset / 4)
  let maxPosition = 0,
    maxVelocity = 0,
    maxOther = 0,
    checked = 0
  const frames: {
    label: string
    tick: number
    alive: number
    admitted: number
    dropped: number
    killed: number
    expired: number
  }[] = []
  async function verify(label: string) {
    const stats = await pool.readStats()
    check(
      !stats.faults && stats.tick === ref.tick && stats.alive === ref.rows.length,
      `${label} ${JSON.stringify(stats)}`,
    )
    const actual = await read(device, pool, stats.alive)
    const expected = ref.bytes()
    const u = new Uint32Array(actual.buffer),
      v = new Uint32Array(expected.buffer)
    for (let i = 0; i < actual.length; i++) {
      const at = i % (stride / 4)
      if (unsigned.has(at)) {
        check(u[i] === v[i], `${label} wrong integer at word ${i}: ${u[i]} vs ${v[i]}`)
        continue
      }
      const delta = Math.abs(actual[i] - expected[i])
      if (at < 3) maxPosition = Math.max(maxPosition, delta)
      else if (at >= 4 && at < 7) maxVelocity = Math.max(maxVelocity, delta)
      else maxOther = Math.max(maxOther, delta)
      if (!(delta < 0.00025))
        throw Error(`${label} float at ${i} column ${at} got ${actual[i]} expected ${expected[i]}`)
    }
    checked += stats.alive
    frames.push({
      label,
      tick: ref.tick,
      alive: stats.alive,
      admitted: stats.admitted,
      dropped: stats.dropped,
      killed: stats.killed,
      expired: stats.expired,
    })
    return u
  }
  try {
    const a = burst(303),
      b = burst(244, 137)
    const first = pool.emit(a),
      second = pool.emit(b)
    pool.killParticle(first, 7)
    pool.killParticle(first, 136)
    const cancelled = pool.emit(b)
    pool.kill(cancelled)
    ref.emit(first, a, [7, 136])
    ref.emit(second, b)
    audit.submit(pool, 0)
    await verify('fill and overflow')
    for (const n of [1, 17, 14]) {
      ref.advance(n, bindings)
      audit.submit(pool, n / 120, { bindings })
      await verify(`advance ${n}`)
    }
    const old = await read(device, pool, ref.rows.length)
    const paused = audit.submit(pool, 0)
    const held = await verify('pause')
    check(
      !paused.dispatches && new Uint32Array(old.buffer).every((x, i) => x === held[i]),
      'Pause changed the state',
    )
    for (const index of [102, 13, 204, 37, 128]) {
      ref.kill(second, index)
      pool.killParticle(second, index)
    }
    const c = burst(180, 3),
      third = pool.emit(c)
    ref.advance(10, bindings)
    ref.emit(third, c)
    audit.submit(pool, 10 / 120, { bindings })
    await verify('reclaim and refill')
    ref.kill(first)
    pool.kill(first)
    const revised = [{ field: 'heat', id: 'new', value: 0.6, radius: 20, position: [0, 0, 0] as const }]
    ref.replace(revised)
    audit.submit(pool, 0, { fields: revised })
    await verify('remove batch and replace fields')
    ref.advance(26, bindings)
    audit.submit(pool, 26 / 120, { bindings })
    await verify('retained fields')
    ref.advance(100, bindings)
    audit.submit(pool, 100 / 120, { bindings })
    await verify('drain')
    check(!ref.rows.length, 'The pool failed to drain')
    return { checked, maxPosition, maxVelocity, maxOther, frames }
  } finally {
    pool.dispose()
  }
}

export async function schedules(device: GPUDevice, audit: Audit) {
  const pool = await createParticlePool(device, settings(257))
  const sequences = [
    ...[30, 60, 144].map(hz => Array(hz / 2).fill(1 / hz)),
    Array(5).fill([0.012, 0.018, 0.005, 0.027, 0.038]).flat(),
  ]
  let baseline: Uint32Array | undefined,
    rows = 0
  try {
    for (const sequence of sequences) {
      pool.reset()
      check((await pool.readStats()).alive === 0, 'Reset left a stale draw count')
      pool.emit(burst(257))
      audit.submit(pool, 0)
      for (const dt of sequence) audit.submit(pool, dt, { bindings })
      const stats = await pool.readStats()
      check(stats.tick === 60 && stats.alive > 0, 'Incorrect fixed tick or lifetime')
      const values = await read(device, pool, stats.alive)
      const words = new Uint32Array(values.buffer)
      // Reset preserves public batch identity, so compare every other word.
      const n = pool.layout.stride / 4
      baseline ??= words
      check(
        words.length === baseline.length && words.every((x, i) => i % n === 16 || x === baseline![i]),
        'Frame partition changed the live stream',
      )
      rows += stats.alive
    }
    return { frames: sequences.map(s => s.length), tick: 60, rows }
  } finally {
    pool.dispose()
  }
}

export async function pressure(device: GPUDevice, audit: Audit) {
  // 258 tiles exercise the multi-tile-per-lane prefix stage and tail workgroup.
  const capacity = 33013
  const pool = await createParticlePool(device, {
    capacity,
    eventCapacity: 6,
    plane: { normal: [0, 1, 0], response: 'kill' },
  })
  const launch = { velocity: [0, -1, 0] as const, lifetime: 2 }
  try {
    pool.emit({ ...launch, count: 20000, position: [0, 0.1, 0] })
    const survivor = pool.emit({ ...launch, count: 15000, position: [0, 1, 0] })
    const first = audit.submit(pool, 0)
    const before = await pool.readStats()
    check(before.alive === capacity && before.dropped === 1987, 'Capacity overflow')
    pool.killParticle(survivor, 88)
    pool.killParticle(survivor, 256)
    const next = pool.emit({ ...launch, count: 22222, position: [0, 2, 0] })
    const refill = audit.submit(pool, 0.2)
    const stats = await pool.readStats()
    check(
      stats.contacts === 20000 &&
        stats.killed === 20002 &&
        stats.admitted === 20002 &&
        stats.dropped === 2220,
      'Incorrect reclamation',
    )
    check(
      stats.eventOverflow === 19994 && (await pool.readEvents()).length === 6,
      'Event cap was not enforced',
    )
    const stream = await read(device, pool, capacity),
      u = new Uint32Array(stream.buffer)
    let old = 0
    for (let i = 0; i < capacity; i++) {
      const at = (i * pool.layout.stride + pool.layout.identity) / 4
      if (i < 13011) {
        if (old === 88 || old === 256) old++
        check(u[at] === survivor && u[at + 1] === old++, 'Survivors changed order')
      } else check(u[at] === next && u[at + 1] === i - 13011, 'Newborns changed order')
    }
    return { capacity, firstBytes: first.uploadedBytes, refillBytes: refill.uploadedBytes, stats }
  } finally {
    pool.dispose()
  }
}
