import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { type Audit, check, near, read } from './audit.ts'

export async function contacts(device: GPUDevice, audit: Audit) {
  const responses = []
  for (const response of ['bounce', 'slide', 'rest', 'kill'] as const) {
    const pool = await createParticlePool(device, {
      capacity: 7,
      hz: 10,
      eventCapacity: 3,
      plane: { normal: [0, 2, 0], response, restitution: 0.5, friction: 0.25 },
    })
    try {
      const id = pool.emit({ count: 5, lifetime: 1, position: [0, 0.25, 0], velocity: [2, -2, 0] })
      audit.submit(pool, 0)
      audit.submit(pool, 0.2)
      // Request both snapshots before the next update to verify queue ordering.
      const reports = pool.readEvents(),
        stats = pool.readStats()
      const state = read(device, pool, response === 'kill' ? 0 : 5)
      audit.submit(pool, 0)
      const events = await reports,
        s = await stats,
        row = await state
      check(events.length === 3 && s.eventOverflow === 2 && s.contacts === 5, 'Bounded event capacity')
      check(new Set(events.map(e => e.index)).size === 3, 'Duplicate contact')
      for (const e of events) {
        check(e.kind === 'contact' && e.batch === id && e.index < 5, 'Wrong event identity')
        near(e.time, 0.125)
        near(e.age, 0.125)
        near(e.position[0], 0.25)
        near(e.position[1], 0)
        near(e.velocity[0], 2)
        near(e.velocity[1], -2)
        near(e.normal[1], 1)
      }
      if (response === 'kill') {
        check(s.alive === 0 && s.killed === 5, 'Contact failed to kill')
      } else {
        near(row[0], response === 'rest' ? 0.25 : 0.3625)
        near(row[1], response === 'bounce' ? 0.075 : 0)
        near(row[4], response === 'rest' ? 0 : 1.5)
        near(row[5], response === 'bounce' ? 1 : 0)
        near(row[13], 1)
      }
      check(!(await pool.readEvents()).length, 'Pause repeated an event')
      responses.push({
        response,
        alive: s.alive,
        recorded: s.eventCount,
        dropped: s.eventOverflow,
        hit: events[0].time,
      })
    } finally {
      pool.dispose()
    }
  }
  const repeats = []
  for (const once of [true, false]) {
    const pool = await createParticlePool(device, {
      capacity: 1,
      eventCapacity: 32,
      behaviors: [{ kind: 'gravity', value: [0, -9.81, 0] }],
      plane: { normal: [0, 1, 0], response: 'bounce', restitution: 0.75, once },
    })
    try {
      pool.emit({ count: 1, lifetime: 3, position: [0, 0.45, 0], velocity: [0.5, -1, 0] })
      audit.submit(pool, 0)
      audit.submit(pool, 2)
      const events = await pool.readEvents(),
        stats = await pool.readStats()
      check(
        stats.contacts >= 3 && stats.eventCount === (once ? 1 : stats.contacts),
        'Repeat contacts or event filter',
      )
      for (let j = 1; j < events.length; j++)
        check(events[j].time > events[j - 1].time, 'Repeated impact time')
      const row = await read(device, pool, 1)
      check(row[1] >= -1e-5, 'Plane penetration')
      repeats.push({ once, contacts: stats.contacts, events: events.length })
    } finally {
      pool.dispose()
    }
  }
  const life = await createParticlePool(device, {
    capacity: 1,
    hz: 10,
    eventCapacity: 4,
    events: ['birth', 'death'],
  })
  try {
    const b = { count: 1, lifetime: 0.125, position: [0, 0, 0] as const, velocity: [1, 0, 0] as const }
    const first = life.emit(b)
    audit.submit(life, 0)
    const second = life.emit(b)
    audit.submit(life, 0.2)
    const events = await life.readEvents()
    const old = events.find(e => e.kind === 'death'),
      next = events.find(e => e.kind === 'birth')
    check(
      old && old.batch === first && next && next.batch === second,
      'A death failed to free the slot for a pending birth',
    )
    near(old.position[0], 0.125)
    near(old.time, 0.125)
    near(next.age, 0)
    near(next.time, 0.2)
  } finally {
    life.dispose()
  }
  return { responses, repeats }
}
