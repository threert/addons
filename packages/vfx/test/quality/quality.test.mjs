import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adaptiveBudgets, qualityKinds, QualityFrame } from '../../src/quality/index.ts'

const request = { id: 'p', kind: 'particles', count: 1 }
function balanced(stats) {
  const { byKind, ...totals } = stats
  assert.ok(Object.isFrozen(stats))
  assert.ok(Object.isFrozen(byKind))
  for (const c of [stats, ...Object.values(byKind)]) {
    assert.ok(Object.isFrozen(c))
    assert.equal(c.requested, c.visible + c.culled)
    assert.equal(c.visible, c.drawn + c.budgeted)
    assert.ok(c.thinned <= c.budgeted)
    assert.ok(c.primaryDrawn <= c.primary && c.primaryDrawn <= c.drawn)
    assert.ok(c.visible >= c.primary + c.thinned)
  }
  for (const key of Object.keys(totals)) {
    assert.equal(
      totals[key],
      qualityKinds.reduce((sum, kind) => sum + byKind[kind][key], 0),
      key,
    )
  }
}

test('explicit caps and hard limits apply in both modes, zero disables a kind', () => {
  const q = new QualityFrame()
  const options = { budget: 3, budgets: { particles: 7, ribbons: 0, lights: 20, meshes: 3 } }
  const limits = { particles: 9, lights: 2, meshes: 15, arcs: 40 }
  for (const quality of ['adaptive', 'full']) {
    q.begin([], { ...options, quality }, limits)
    assert.equal(q.mode, quality)
    for (const kind of qualityKinds) q.request({ id: kind, kind, count: 100 })
    balanced(q.resolve())
    assert.deepEqual(
      qualityKinds.map(kind => q.limit(kind)),
      [7, 0, 2, 3, 40],
    )
    for (const kind of qualityKinds) assert.equal(q.grant(kind), q.limit(kind))
    assert.equal(q.stats.drawn, 52)
    q.begin([], { quality, budget: 0 })
    q.request(request)
    balanced(q.resolve())
    assert.equal(q.grant(request.id), 0)
    assert.equal(q.stats.budgeted, 1)
  }
  q.begin()
  for (const kind of qualityKinds) assert.equal(q.limit(kind), Infinity)
  q.begin([], { quality: 'adaptive' })
  for (const kind of qualityKinds) assert.equal(q.limit(kind), adaptiveBudgets[kind])
  q.begin([], { quality: 'adaptive', budget: 6000 }, { particles: 7000, lights: 90 })
  assert.equal(q.limit('particles'), 6000)
  assert.equal(q.limit('lights'), adaptiveBudgets.lights)
  q.begin([], { quality: 'adaptive' }, { particles: 1024 })
  assert.equal(q.limit('particles'), 1024)
})

test('primary overload is max-min fair per play, then per layer, with leftovers by distance', () => {
  const q = new QualityFrame()
  const rows = [
    { id: 'a1', group: 'a', count: 100, distance: 2 },
    { id: 'a2', group: 'a', count: 100, distance: 3 },
    { id: 'b', group: 'b', count: 100, distance: 9 },
    { id: 'c', group: 'c', count: 1, distance: 30 },
    { id: 'low', group: 'd', count: 200, priority: -1, distance: 0 },
    { id: 'detail', group: 'e', count: 200, priority: 999, importance: 'detail', distance: 0 },
  ]
  const expected = [
    [0, [0, 0, 0, 0, 0, 0]],
    [1, [1, 0, 0, 0, 0, 0]],
    [2, [1, 0, 1, 0, 0, 0]],
    [3, [1, 0, 1, 1, 0, 0]],
    [10, [3, 2, 4, 1, 0, 0]],
    [290, [95, 94, 100, 1, 0, 0]],
    [302, [100, 100, 100, 1, 1, 0]],
    [502, [100, 100, 100, 1, 200, 1]],
    [999, [100, 100, 100, 1, 200, 200]],
  ]
  for (const [budget, grants] of expected) {
    for (const order of [rows, rows.toReversed()]) {
      q.begin([], { quality: 'adaptive', budget })
      for (const row of order) q.request({ ...request, ...row })
      const stats = q.resolve()
      assert.equal(stats.primary, 501)
      assert.equal(stats.primaryDrawn, Math.min(budget, 501))
      assert.deepEqual(
        rows.map(row => q.grant(row.id)),
        grants,
      )
      balanced(stats)
    }
  }
})

test('adaptive distance thinning affects detail particles only and keeps small layers', () => {
  const q = new QualityFrame()
  const cases = [
    [20, 9],
    [20.1, 5],
    [40, 5],
    [40.1, 3],
    [100, 3],
  ]
  for (const quality of ['full', 'adaptive']) {
    q.begin([], { quality })
    for (const [distance] of cases) {
      q.request({ ...request, id: String(distance), count: 9, importance: 'detail', distance })
    }
    q.request({ ...request, id: 'one', importance: 'detail', distance: 100 })
    q.request({ ...request, id: 'primary', count: 10, distance: 100 })
    q.request({ id: 'mesh', kind: 'meshes', count: 10, importance: 'detail', distance: 100 })
    balanced(q.resolve())
    assert.equal(q.grant('primary'), 10)
    assert.equal(q.grant('one'), 1)
    assert.equal(q.grant('mesh'), 10)
    for (const [distance, expected] of cases) {
      assert.equal(q.grant(String(distance)), quality === 'full' ? 9 : expected)
    }
    assert.equal(q.stats.thinned, quality === 'full' ? 0 : 20)
    assert.equal(q.stats.thinned, q.stats.budgeted)
  }
})

test('prewarm, frame isolation, snapshot immutability and release', () => {
  const q = new QualityFrame()
  q.reserve(7, 3)
  q.reserve(2, 1)
  const empty = { views: 0, viewCapacity: 3, requests: 0, requestCapacity: 7, groupCapacity: 7 }
  assert.deepEqual(q.resources, empty)
  assert.throws(() => q.request(request), /gather/i)
  assert.throws(() => q.resolve(), /gather/i)
  assert.throws(() => q.grant('p'), /resolve/i)
  q.begin([], { budget: 2 })
  for (let i = 0; i < 7; i++) q.request({ ...request, id: String(i), count: 2, group: i })
  assert.throws(() => q.grant('0'), /resolve/i)
  const old = q.resolve()
  assert.deepEqual(q.resources, { ...empty, requests: 7 })
  assert.equal(q.grant('0'), 1)
  assert.equal(q.grant('1'), 1)
  assert.equal(q.grant('2'), 0)
  assert.equal(q.grant('missing'), 0)
  assert.throws(() => q.resolve(), /gather/i)
  assert.throws(() => q.visible('particles', 0, 0, 0), /gather/i)
  assert.throws(() => q.request(request), /gather/i)
  assert.throws(() => {
    old.byKind.particles.drawn = 1
  }, TypeError)
  q.begin()
  balanced(q.resolve())
  assert.deepEqual(q.resources, empty)
  assert.equal(q.grant('0'), 0)
  assert.equal(q.stats.drawn, 0)
  assert.equal(old.drawn, 2)
  assert.equal(old.requested, 14)
  q.dispose()
  q.dispose()
  assert.deepEqual(q.resources, {
    views: 0,
    viewCapacity: 0,
    requests: 0,
    requestCapacity: 0,
    groupCapacity: 0,
  })
  assert.throws(() => q.begin(), /disposed/i)
  assert.throws(() => q.reserve(1), /disposed/i)
})

test('validation rejects malformed input without silently allocating or leaking grants', () => {
  const q = new QualityFrame()
  for (const x of [-1, NaN, Infinity, 0.5, '4', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => q.begin([], { budget: x }), RangeError)
    assert.throws(() => q.begin([], { budgets: { arcs: x } }), RangeError)
    assert.throws(() => q.begin([], {}, { ribbons: x }), RangeError)
    assert.throws(() => q.reserve(x), RangeError)
    assert.throws(() => q.reserve(0, x), RangeError)
    q.begin()
    assert.throws(() => q.request({ ...request, count: x }), RangeError)
    assert.throws(() => q.visible('particles', 0, 0, 0, 0, x), RangeError)
  }
  assert.throws(() => q.reserve(Number.MAX_SAFE_INTEGER), RangeError)
  assert.throws(() => q.reserve(0, Number.MAX_SAFE_INTEGER), RangeError)
  assert.throws(() => q.begin([], { quality: 'fast' }), RangeError)
  assert.throws(() => q.begin([], { budgets: Object.create({ particles: -1 }) }), RangeError)
  assert.throws(() => q.begin([], {}, Object.create({ arcs: -1 })), RangeError)
  assert.ok(Object.isFrozen(qualityKinds))
  assert.ok(Object.isFrozen(adaptiveBudgets))
  assert.throws(() => q.begin([], { budgets: { particle: 2 } }), RangeError)
  assert.throws(() => q.begin([], { budgets: [] }), TypeError)
  q.begin()
  for (const fields of [
    { kind: 'bogus' },
    { id: '' },
    { id: 1 },
    { priority: NaN },
    { importance: 'other' },
    { group: {} },
    { distance: -1 },
    { distance: Infinity },
    { rankDistance: -1 },
    { rankDistance: Infinity },
    { bounds: { center: [1, 2, 3], radius: NaN } },
  ]) {
    assert.throws(() => q.request({ ...request, ...fields }))
  }
  assert.throws(() => q.probe('invalid', 0, 0, 0), RangeError)
  q.request({ ...request, count: 0 })
  assert.throws(() => q.request(request), /duplicate/i)
  balanced(q.resolve())
  assert.equal(q.stats.requested, 0)
})

test('large counts share in bounded work and unsafe aggregate totals fail before resolve', () => {
  const max = Number.MAX_SAFE_INTEGER,
    unit = (max - 1) / 2
  const q = new QualityFrame()
  q.begin([], { budget: max - 2 })
  q.request({ ...request, id: 'a', count: unit })
  q.request({ ...request, id: 'b', count: unit + 1 })
  assert.throws(() => q.request({ ...request, id: 'overflow', kind: 'arcs' }), RangeError)
  balanced(q.resolve())
  assert.equal(q.stats.requested, max)
  assert.equal(q.grant('a'), unit)
  assert.equal(q.grant('b'), unit - 1)
  assert.equal(q.stats.budgeted, 2)
})

test('mixed numeric and string group keys stay distinct when a tie cannot be split evenly', () => {
  const q = new QualityFrame()
  q.begin([], { budget: 7 })
  for (const [id, group] of [
    ['one', '1'],
    ['two', 2],
    ['other', 1],
  ])
    q.request({ ...request, id, group, count: 32 })
  balanced(q.resolve())
  assert.deepEqual(
    ['one', 'two', 'other'].map(id => q.grant(id)),
    [2, 2, 3],
  )
})

// Independent, deliberately slow reference. Consume one token per play on each
// round. Within the play, cycle through the least-served nonempty layers.
function oracle(rows, budget) {
  const grants = new Map(rows.map(row => [row.id, 0]))
  const ordered = (a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (const importance of ['primary', 'detail']) {
    for (const priority of [1, 0, -1]) {
      const tier = rows.filter(r => r.count && r.importance === importance && r.priority === priority)
      const plays = [...new Set(tier.map(r => r.group))]
        .map(id => {
          const layers = tier.filter(r => r.group === id)
          return { id, distance: Math.min(...layers.map(r => r.rankDistance ?? r.distance)), layers }
        })
        .sort(ordered)
      let makingProgress = true
      while (budget && makingProgress) {
        makingProgress = false
        for (const play of plays) {
          if (!budget) break
          const active = play.layers.filter(r => grants.get(r.id) < r.count)
          if (!active.length) continue
          active.sort(
            (a, b) =>
              grants.get(a.id) - grants.get(b.id) ||
              (importance === 'detail' && a.kind === 'particles' ? (a.id < b.id ? -1 : 1) : ordered(a, b)),
          )
          const id = active[0].id
          grants.set(id, grants.get(id) + 1)
          makingProgress = true
          --budget
        }
      }
    }
  }
  return grants
}

test('500 deterministic mixed demands match a one-token reference in either gathering order', () => {
  const q = new QualityFrame()
  let seed = 0xf1231234
  function random(max) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((max * seed) / 2 ** 32)
  }
  for (let trial = 0; trial < 500; trial++) {
    const kind = qualityKinds[trial % qualityKinds.length]
    const rows = Array.from({ length: 1 + random(36) }, (_, i) => ({
      id: 'id' + i,
      group: 'play' + random(5),
      kind,
      count: random(12),
      priority: random(3) - 1,
      importance: random(3) ? 'primary' : 'detail',
      distance: random(8),
      rankDistance: random(3) ? undefined : random(9),
    }))
    const budget = random(rows.reduce((sum, r) => sum + r.count, 0) + 6)
    const expected = oracle(rows, budget)
    for (const order of [rows, rows.toReversed()]) {
      q.begin([], { budgets: { [kind]: budget } })
      for (const row of order) q.request(row)
      balanced(q.resolve())
      for (const [id, n] of expected) assert.equal(q.grant(id), n, 'trial ' + trial + ' / ' + id)
    }
  }
})

test('distance refinement considers only ambiguous winners for the final indivisible slots', () => {
  const q = new QualityFrame()
  const rows = [
    ['near', 1, 2, 1.2],
    ['mid', 3, 7, 6],
    ['closer', 3.5, 8, 4],
    ['far', 20, 22, 21],
  ]
  for (const budget of [2, 4, 8, 0, 400]) {
    const invoked = []
    q.begin([], { budget })
    for (const [id, distance, distanceUpper, actual] of rows) {
      q.request({
        ...request,
        id,
        count: 100,
        distance,
        distanceUpper,
        refineDistance() {
          invoked.push(id)
          return actual
        },
      })
    }
    balanced(q.resolve())
    if (budget === 2) {
      assert.equal(q.grant('near'), 1)
      assert.equal(q.grant('closer'), 1)
      assert.deepEqual(invoked.sort(), ['closer', 'mid'])
      assert.equal(q.refinements, 2)
    } else {
      assert.deepEqual(invoked, [])
      assert.equal(q.refinements, 0)
    }
  }
})

test('a single play breaks detail particle ties by stable key, while primary and cross-play ties use distance', () => {
  const q = new QualityFrame()
  for (const defer of [false, true]) {
    for (const kind of ['particles', 'ribbons']) {
      for (const importance of ['detail', 'primary']) {
        for (const samePlay of [false, true]) {
          const stable = samePlay && kind === 'particles' && importance === 'detail'
          for (const order of [
            ['a', 'z'],
            ['z', 'a'],
          ]) {
            q.begin([], { quality: 'adaptive', budgets: { [kind]: 3 } })
            for (const id of order) {
              const exact = id === 'a' ? 9 : 2
              q.request({
                kind,
                id,
                count: 8,
                group: samePlay ? 'root' : id,
                importance,
                distance: defer ? 1 : exact,
                distanceUpper: 12,
                refineDistance: defer ? () => exact : undefined,
              })
            }
            q.resolve()
            assert.equal(q.grant('a'), stable ? 2 : 1)
            assert.equal(q.grant('z'), stable ? 1 : 2)
            if (stable) assert.equal(q.refinements, 0)
          }
        }
      }
    }
  }
})

test('lazy distance intervals preserve exact grants over 1,500 mixed random populations', () => {
  const exact = new QualityFrame(),
    lazy = new QualityFrame()
  let seed = 0x65848568
  function random(max) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((max * seed) / 2 ** 32)
  }
  let callbacks = 0
  for (let trial = 0; trial < 1500; trial++) {
    const count = 1 + random(36),
      budget = random(count * 6)
    const options = { quality: 'adaptive', budget }
    exact.begin([], options)
    lazy.begin([], options)
    const invoked = new Set()
    for (let i = 0; i < count; i++) {
      const d = random(65)
      const row = {
        ...request,
        id: 'task' + i,
        group: random(8),
        count: random(16),
        priority: random(2),
        importance: random(3) ? 'primary' : 'detail',
        distance: d,
        rankDistance: random(3) ? undefined : random(65),
      }
      exact.request(row)
      if (random(4)) {
        lazy.request({
          ...row,
          distance: Math.max(0, d - random(13)),
          distanceUpper: d + random(17),
          refineDistance() {
            assert.ok(!invoked.has(i))
            invoked.add(i)
            return d
          },
        })
      } else lazy.request(row)
    }
    assert.deepEqual(lazy.resolve(), exact.resolve())
    assert.equal(lazy.refinements, invoked.size)
    callbacks += invoked.size
    for (let i = 0; i < count; i++)
      assert.equal(lazy.grant('task' + i), exact.grant('task' + i), 'trial ' + trial + ' / ' + i)
  }
  assert.ok(callbacks > 500)
})

test('invalid evaluator output fails without poisoning the next frame', () => {
  const q = new QualityFrame()
  q.begin([], { budget: 1 })
  assert.throws(
    () => q.request({ ...request, distance: 3, distanceUpper: 2, refineDistance: () => 2 }),
    RangeError,
  )
  q.request({ ...request, distance: 1, distanceUpper: 9, refineDistance: () => 10 })
  q.request({ ...request, id: 'other', distance: 4 })
  assert.throws(() => q.resolve(), /outside its bounds/i)
  q.begin()
  q.request(request)
  assert.equal(q.resolve().drawn, 1)
  assert.equal(q.refinements, 0)
})

test('a tight nearest result can certify a winner without expanding every initially overlapping hull', () => {
  const q = new QualityFrame()
  q.begin([], { budget: 1 })
  for (let i = 0; i < 128; i++) {
    q.request({ ...request, id: 'job' + i, distance: i, distanceUpper: 150, refineDistance: () => i + 0.2 })
  }
  balanced(q.resolve())
  assert.equal(q.grant('job0'), 1)
  assert.equal(q.refinements, 1)
})

test('anchor rank changes only the inter-play leftover and cannot bypass precise thinning or layer distance', () => {
  const q = new QualityFrame()
  q.begin([], { quality: 'adaptive', budget: 5 })
  q.request({ ...request, id: 'a', count: 12, importance: 'detail', rankDistance: 20, distance: 3 })
  q.request({ ...request, id: 'b', count: 12, importance: 'detail', rankDistance: 1, distance: 42 })
  const stats = q.resolve()
  assert.equal(stats.thinned, 9)
  assert.equal(q.grant('a'), 2)
  assert.equal(q.grant('b'), 3)
  q.begin([], { quality: 'adaptive', budget: 1 })
  q.request({ ...request, id: 'a', group: 'root', rankDistance: 1, distance: 40 })
  q.request({ ...request, id: 'b', group: 'root', rankDistance: 25, distance: 8 })
  q.request({ ...request, id: 'c', group: 'rival', rankDistance: 5, distance: 2 })
  balanced(q.resolve())
  assert.equal(q.grant('a'), 0)
  assert.equal(q.grant('b'), 1)
  assert.equal(q.grant('c'), 0)
  q.begin([], { quality: 'adaptive', budget: 1 })
  for (const id of ['z', 'a']) {
    q.request({
      ...request,
      id,
      distance: 1,
      distanceUpper: 15,
      rankDistance: 6,
      refineDistance: () => assert.fail('anchor tie should use stable ID'),
    })
  }
  balanced(q.resolve())
  assert.equal(q.grant('a'), 1)
  assert.equal(q.refinements, 0)
})
