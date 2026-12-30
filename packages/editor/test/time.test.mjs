import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playBack } from '../src/page/tape.ts'
import { Time, dateOf, randomFrom } from '../src/page/time.ts'
import { tryOut } from '../src/page/trial.ts'

/** A browser whose clock only moves when the test says so. */
function browser() {
  let now = 0
  let ids = 0
  const frames = []
  const timers = new Map()
  const errors = []
  const to = ms => {
    for (;;) {
      const [id, due] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? []
      if (!due || due.at > ms) break
      timers.delete(id)
      now = Math.max(now, due.at)
      due.run()
    }
    now = ms
    for (const f of frames.splice(0)) f(ms)
  }
  return {
    errors,
    /** Time goes on, one frame of the screen after the other. */
    pass(ms) {
      for (const end = now + ms; now < end; ) to(Math.min(end, now + 16))
    },
    /** The game computes for so long. */
    busy: ms => void (now += ms),
    host: {
      now: () => (now += 0.1),
      epoch: 1_000_000,
      frame: f => frames.push(f),
      after(run, ms) {
        timers.set(++ids, { at: now + ms, run })
        return ids
      },
      cancel: id => timers.delete(id),
      report: e => errors.push(e),
    },
  }
}

/** A small game: it moves by its clock, throws dice, and a timer and a key change its speed. */
function game(time, chance) {
  const seen = []
  let speed = 1
  let x = 0
  let last = time.now()
  time.setTimer(true)(() => seen.push(['timer', (speed += chance())]), 50)
  const loop = at => {
    const now = time.now()
    x += (now - last) * speed
    last = now
    seen.push(['frame', at, x])
    time.requestFrame(loop)
  }
  time.requestFrame(loop)
  return { seen, key: () => seen.push(['key', (speed += 10), time.now()]) }
}

test('a held game stands still and goes on without a leap', () => {
  const b = browser()
  const time = new Time(b.host)
  const { seen } = game(time, () => 0)
  b.pass(200)
  time.hold()
  const [at, count] = [time.now(), seen.length]
  let looked = 0
  time.whileHeld = () => looked++
  b.pass(5000)
  assert.equal(time.now(), at)
  assert.equal(seen.length, count)
  assert.ok(looked > 100, 'the screen goes on for the one who looks around')
  time.go()
  b.pass(16)
  assert.ok(time.now() - at < 40, `the clock leapt by ${time.now() - at} ms`)
  assert.ok(seen.length > count)
})

test('a game that never looks at a clock goes on at once, too', () => {
  const b = browser()
  const time = new Time(b.host)
  const steps = []
  let last
  const loop = at => {
    steps.push(at - (last ?? at))
    last = at
    time.requestFrame(loop)
  }
  time.requestFrame(loop)
  b.pass(2000)
  time.hold()
  assert.ok(Math.abs(time.now() - 2000) < 40, `it was played for ${time.now()} ms`)
  b.pass(5000)
  const played = steps.length
  time.go()
  b.pass(100)
  const after = steps.slice(played)
  assert.ok(after.length > 4 && after.slice(1, -1).every(dt => dt > 10 && dt < 40), after.join(' '))
})

test('a tape brings the same game to the same moment', async () => {
  const b = browser()
  const time = new Time(b.host)
  const first = game(time, randomFrom(7))
  for (let i = 0; i < 20; i++) {
    b.pass(37)
    if (i % 5 === 4) {
      time.heard({ type: 'keydown', kind: 'KeyboardEvent', on: '', init: {} })
      first.key()
    }
  }
  time.hold()

  const later = browser()
  later.pass(12_345)
  const again = new Time(later.host)
  again.begin(time.steps[0])
  const second = game(again, randomFrom(7))
  const tape = { seed: 7, epoch: 0, store: [{}, {}], steps: time.steps, signs: [] }
  const steps = await playBack(tape, {
    repeat: step => again.repeat(step, second.key),
    ready: () => true,
    begun: () => again.waiting || again.rings(),
    stray: again.stray.bind(again),
    signs: () => [0, 0, 0],
    coming: () => [],
    hand() {},
    left: () => again.left,
    life: () => 0,
    draw() {},
    progress() {},
    turn: async () => {},
    sleep: async () => {},
    frame: async () => {},
    now: () => 0,
  })
  again.end(time.now())
  assert.deepEqual(steps, { through: time.steps.length, missed: 0 })
  // Before the tape, the clock stands at zero.
  const round = list => list.map(e => e.map(v => (typeof v === 'number' ? Math.round(v) : v)))
  assert.deepEqual(round(second.seen), round(first.seen))
  assert.equal(again.now(), time.now())
})

test('a tape says when what was clicked is not there any more', async () => {
  const done = []
  const click = on => [2, 10, [], { type: 'click', kind: 'MouseEvent', on, init: {} }]
  let clock = 0
  const { missed, through } = await playBack(
    {
      seed: 1,
      epoch: 0,
      store: [{}, {}],
      steps: [[3, 0, []], click('#here'), click('#gone'), [1, 20, []]],
      signs: [],
    },
    {
      repeat: step => done.push(step[3]?.on ?? step[0]),
      ready: ([kind, , , event]) => kind !== 1 && event?.on !== '#gone',
      ...{
        begun: () => true,
        signs: () => [0, 0, 0],
        coming: () => [],
        hand() {},
        stray: () => false,
        left: () => 0,
        life: () => 0,
        now: () => (clock += 50),
      },
      ...{
        draw() {},
        progress() {},
        turn: async () => {},
        sleep: async () => {},
        frame: async () => {},
      },
    },
  )
  assert.deepEqual([done, through, missed], [['#here'], 4, 1])
})

test('a game that waits for its first click gets it', async () => {
  const done = []
  let clock = 0
  const nothing = async () => {}
  const { through } = await playBack(
    {
      steps: [
        [3, 0, []],
        [2, 10, [], { type: 'click', kind: 'MouseEvent', on: '#start', init: {} }],
        [0, 20, []],
      ],
      signs: [],
    },
    {
      repeat: step => done.push(step[0]),
      ready: ([kind]) => kind === 2 || done.length > 0,
      ...{
        begun: () => false,
        signs: () => [0, 0, 0],
        coming: () => [],
        hand() {},
        stray: () => false,
        left: () => 0,
        life: () => 0,
        now: () => (clock += 50),
      },
      ...{ draw() {}, progress() {}, turn: nothing, sleep: nothing, frame: nothing },
    },
  )
  assert.deepEqual([done, through], [[2, 0], 3])
})

/** Plays a tape for a game whose clock only this moves. */
const replay = (tape, game) => {
  let clock = 0
  const nothing = async () => {}
  return playBack(tape, {
    ...{ begun: () => true, ready: () => true, repeat() {}, stray: () => false, signs: () => [0, 0, 0] },
    ...{ left: () => 0, coming: () => [], life: () => 0, now: () => (clock += 50) },
    ...{ hand() {}, draw() {}, progress() {}, turn: nothing, sleep: nothing, frame: nothing },
    ...game,
  })
}

test('a timer of a tape is known by how long it was set for', async () => {
  const b = browser()
  const run = (time, seen, more) => {
    if (more) time.setTimer(false)(() => seen.push('new'), 30)
    time.setTimer(false)(() => seen.push('late'), 50)
    time.setTimer(false)(() => seen.push('later'), 70)
  }
  const time = new Time(b.host)
  const first = []
  run(time, first)
  b.pass(100)
  time.hold()
  assert.deepEqual(first, ['late', 'later'])
  assert.deepEqual(
    time.steps.filter(s => s[0] === 1).map(s => s[3]),
    [50, 70],
  )
  const again = new Time(browser().host)
  again.begin(time.steps[0])
  const second = []
  run(again, second, true)
  await replay(
    { steps: time.steps, signs: [] },
    {
      repeat: step => again.repeat(step, () => {}),
      ready: ([, at, , wait]) => again.rings(at, wait),
      stray: again.stray.bind(again),
    },
  )
  // One that the edited game has brought along rings, too, and in no other one's place.
  assert.deepEqual(second, ['new', 'late', 'later'])
})

test('a timer that is a moment early is left to the tape', async () => {
  const asked = []
  const steps = [
    [3, 0, []],
    [0, 100, []],
    [1, 140, [], 90, 135],
    [0, 900, []],
  ]
  await replay(
    { steps, signs: [] },
    { stray: (by, soon) => asked.push([by, soon(90, 100), soon(40, 100)]) < 0 },
  )
  assert.deepEqual(asked, [
    [100, true, false],
    [140, true, false],
    [900, false, false],
    [900, false, false],
  ])
})

test('a timer that has rung is over, even if the next frame bears an earlier time', async () => {
  let rung = false
  const { through } = await replay(
    {
      steps: [
        [3, 0, []],
        [1, 200, [], 200, 200],
        [0, 199, []],
      ],
      signs: [],
    },
    { ready: ([kind]) => kind !== 0 || rung, stray: (_, soon, ahead) => !!ahead && (rung ||= !soon(200)) },
  )
  assert.equal(through, 3)
})

test('what is due much later rings only when nothing else comes', async () => {
  const start = async silent => {
    let clock = 0
    let rung = 0
    const { through } = await replay(
      {
        steps: [
          [3, 0, []],
          [0, 3000, []],
        ],
        signs: [],
      },
      {
        now: () => (clock += 5),
        ready: ([kind]) => kind !== 0 || clock > silent || rung > 0,
        stray: (...[, , ahead]) => ahead?.(0) === Infinity && ++rung > 0,
      },
    )
    return [through, rung]
  }
  assert.deepEqual(await start(4500), [2, 0], 'a start that is as silent as then')
  assert.deepEqual(await start(Infinity), [2, 1], 'a pause that an edit has put before it')
})

test('a game that asks every moment whether it may start is let start, however late', async () => {
  let clock = 0
  const time = new Time({ ...browser().host, now: () => clock })
  time.begin([3, 0, []])
  let asked = 0
  time.setTimer(true)(() => asked++, 100)
  // The edit lets it wait for half a second.
  time.setTimer(false)(() => time.requestFrame(() => {}), 500)
  const { through } = await replay(
    {
      steps: [
        [3, 0, []],
        [0, 16, []],
      ],
      signs: [],
    },
    {
      now: () => (clock += 1),
      ready: ([kind]) => kind !== 0 || time.waiting,
      stray: time.stray.bind(time),
    },
  )
  assert.equal(through, 2)
  assert.ok(clock < 800 && asked < 8, `after ${clock} ms, asked ${asked} times`)
})

test('a timer of the tape keeps its place when the first frame takes longer than then', async () => {
  let clock = 0
  const time = new Time({ ...browser().host, now: () => clock })
  time.begin([3, 0, []])
  const rung = []
  time.setTimer(true)(() => rung.push(time.latest), 220)
  let early = 0
  await replay(
    {
      steps: [
        [3, 0, []],
        [0, 100, []],
        [1, 220, [], 220, 220],
        [0, 230, []],
        [1, 440, [], 220, 440],
      ],
      signs: [],
    },
    {
      now: () => (clock += 5),
      ready: ([kind, at, , wait]) => (kind === 1 ? time.rings(at, wait) : clock > 2500),
      stray: (...args) => time.stray(...args) && !!++early,
      repeat: step => step[0] === 1 && time.repeat(step, () => {}),
    },
  )
  assert.deepEqual([rung, early], [[220, 440], 0])
})

test('what is set for much later does not ring while a model still loads', async () => {
  let clock = 0
  let rung = 0
  const time = new Time({ ...browser().host, now: () => clock })
  time.begin([3, 0, []])
  time.setTimer(false)(() => rung++, 30_000)
  const steps = [
    [3, 0, []],
    [0, 100, []],
  ]
  const { through } = await replay(
    { steps, signs: [] },
    {
      now: () => (clock += 5),
      life: () => Math.min(clock, 5000),
      ready: () => clock > 5500,
      stray: time.stray.bind(time),
      repeat: () => {},
    },
  )
  assert.deepEqual([through, rung], [steps.length, 0])
})

test('a game that asks by a timer whether it is ready may take longer, also if that timer goes on after', async () => {
  let clock = 0
  let asked = 0
  const time = new Time({ ...browser().host, now: () => clock })
  time.begin([3, 0, []])
  time.setTimer(true)(() => asked++, 100)
  const { through } = await replay(
    {
      steps: [
        [3, 0, []],
        ...[100, 200].map(at => [1, at, [], 100, at]),
        [0, 250, []],
        ...[300, 400].map(at => [1, at, [], 100, at]),
        [0, 450, []],
      ],
      signs: [],
    },
    {
      now: () => (clock += 5),
      ready: ([kind, at, , wait]) => (kind === 1 ? time.rings(at, wait) : asked > 5),
      stray: time.stray.bind(time),
      repeat: step => step[0] === 1 && time.repeat(step, () => {}),
    },
  )
  assert.equal(through, 7)
})

test('timers that were set for equally long don’t slow each other down', async () => {
  /** How often each of the intervals rings on a tape of a second with one of them, and how often one did on the tape.
   *  `slow`: how long each frame takes. */
  const count = async (wait, slow, more) => {
    const b = browser()
    const time = new Time(b.host)
    let first = 0
    time.setTimer(true)(() => first++, wait)
    const frame = () => {
      b.busy(slow)
      time.requestFrame(frame)
    }
    time.requestFrame(frame)
    b.pass(1000)
    time.hold()
    const again = new Time(browser().host)
    again.begin(time.steps[0])
    const rung = Array(more).fill(0)
    for (const i of rung.keys()) again.setTimer(true)(() => rung[i]++, wait)
    await replay(
      { steps: time.steps, signs: [] },
      {
        repeat: step => step[0] === 1 && again.repeat(step, () => {}),
        ready: ([kind, at, , w]) => kind !== 1 || again.rings(at, w),
        stray: again.stray.bind(again),
      },
    )
    return [first, ...rung]
  }
  for (const wait of [10, 16, 30, 50, 100, 220])
    for (const [slow, more] of [
      [1, 2],
      [22, 1],
      [30, 1],
    ]) {
      const [first, ...all] = await count(wait, slow, more)
      for (const n of all)
        assert.ok(
          Math.abs(n - first) < 2,
          `${all} instead of ${first} in steps of ${wait} ms with frames of ${slow} ms`,
        )
    }
})

test('an interval that an edit has made slower rings less often, whatever it did at each turn', async () => {
  const count = async (time, b, wait) => {
    let rung = 0
    time.setTimer(true)(() => rung++, wait)
    const frame = () => time.requestFrame(frame)
    time.requestFrame(frame)
    b?.pass(2000)
    return () => rung
  }
  const b = browser()
  const time = new Time(b.host)
  await count(time, b, 16)
  time.hold()
  let clock = 0
  const again = new Time({ ...browser().host, now: () => clock })
  again.begin(time.steps[0])
  const rung = await count(again, undefined, 40)
  // A number is drawn at each turn.
  let drawn = 0
  const signs = time.steps.flatMap((s, i) => (s[0] === 1 ? [[i + 1, 0, ++drawn, 0]] : []))
  await replay(
    { steps: time.steps, signs },
    {
      now: () => (clock += 5),
      signs: () => [0, rung(), 0],
      repeat: step => again.repeat(step, () => {}),
      ready: ([kind, at, , wait]) => (kind === 1 ? again.rings(at, wait) : again.waiting),
      stray: again.stray.bind(again),
    },
  )
  assert.ok(Math.abs(rung() - 2000 / 40) < 2, `${rung()} times in 2 s`)
})

test('a file that the game gets is there at the same step again', async () => {
  let clock = 0
  const seen = []
  const load = { url: 'boss.glb', came: 1, ways: [] }
  const frames = [100, 200, 300, 400].map(at => [0, at, []])
  await replay(
    {
      steps: [[3, 0, []], ...frames],
      signs: [
        [1, 20, 0, 0],
        [3, 25, 0, 0],
      ],
      files: [
        [1, 'boss.glb'],
        [3, 'boss.glb'],
        [4, 'taken-out.glb'],
      ],
    },
    {
      now: () => (clock += 5),
      // The edit has brought more objects than the file does.
      signs: () => [30, 0, 0],
      coming: () => (clock > 4000 ? [] : [load, { url: 'new.glb', came: 0, ways: [{ since: 1 }] }]),
      repeat: () => seen.push(clock > 4000),
    },
  )
  assert.deepEqual(seen, [false, false, true, true])
})

test('a file that an edit has brought along is waited for a few steps later', async () => {
  let clock = 0
  const seen = []
  const load = { url: 'boat.glb', came: 0, ways: [{ since: 1 }] }
  const frames = Array.from({ length: 12 }, (_, i) => [0, 16 * (i + 1), []])
  await replay(
    { steps: [[3, 0, []], ...frames], signs: [] },
    {
      now: () => (clock += 5),
      coming: () => (clock > 1500 ? [] : [load]),
      repeat: () => seen.push(clock > 1500),
    },
  )
  assert.deepEqual(
    seen,
    frames.map((_, i) => i > 6),
  )
})

test('what a game does not do while it rests is not waited for', async () => {
  let clock = 0
  const click = { type: 'click', on: 'button' }
  const frames = Array.from({ length: 60 }, (_, i) => [0, 100 + 16 * i, []])
  const timers = Array.from({ length: 6 }, (_, i) => [1, 1100 + i, [], 70 + i, 1000])
  const done = []
  let at
  const { through } = await replay(
    {
      steps: [[3, 0, []], ...frames, ...timers, [2, 1200, [], click]],
      signs: frames.map((_, i) => [i + 2, i, i, i]),
    },
    {
      now: () => ++clock,
      signs: () => [0, 0, 0],
      // An edit has broken it, or it has lost sooner.
      ready: step => step[0] === 2 || (step[0] === 0 && step[1] < 100),
      repeat: step => void (step[0] === 2 && done.push(step[3].type) && (at = clock)),
    },
  )
  assert.deepEqual([done, through], [['click'], 1])
  assert.ok(at < 7500, `the click came after ${at} ms`)
})

test('what came after a timer that an edit has taken out is there before the next click', async () => {
  const done = []
  const click = { type: 'click', on: 'button' }
  await replay(
    {
      steps: [
        [3, 0, []],
        [1, 100, [], 80, 100],
        [2, 200, [], click],
      ],
      signs: [],
      files: [[2, 'rules.json']],
    },
    {
      ready: step => step[0] !== 1,
      repeat: () => done.push('click'),
      hand: step => void (step === 2 && !done.includes('rules') && done.push('rules')),
    },
  )
  assert.deepEqual(done, ['rules', 'click'])
})

test('a model that an edit has brought along just before the pause is waited for at the end', async () => {
  let clock = 0
  let there = false
  await replay(
    {
      steps: [
        [3, 0, []],
        [0, 16, []],
      ],
      signs: [],
    },
    {
      now: () => (clock += 5),
      coming: () => ((there = clock > 900) ? [] : [{ url: 'boat.glb', came: 0, ways: [{ since: 1 }] }]),
    },
  )
  assert.ok(there)
})

test('files keep their order as long as one after the other comes, however slowly', async () => {
  let clock = 0
  let given
  await replay(
    {
      steps: [
        [3, 0, []],
        [0, 16, []],
      ],
      signs: [],
      files: [[1, 'a.glb']],
    },
    {
      now: () => (clock += 5),
      life: () => Math.floor(Math.min(clock, 2000) / 400),
      coming: () => (clock > 4000 ? [] : [{ url: 'a.glb', came: 0, ways: [] }]),
      hand: (_, all) => void (all && (given ??= clock)),
    },
  )
  assert.ok(given > 2500 && given < 2600, `given up after ${given} ms`)
})

test('what the game does after a step when something has been loaded belongs to that step', async () => {
  let clock = 0
  const seen = []
  await replay(
    {
      steps: [
        [3, 0, []],
        [0, 100, [100, 101]],
        [0, 200, [200]],
      ],
      signs: [],
    },
    {
      now: () => (clock += 5),
      left: () => (clock > 700 ? 0 : 1),
      repeat: () => seen.push(clock > 700),
    },
  )
  assert.deepEqual(seen, [false, true])
})

test('a timer that slow frames have held up is still the one on the tape', async () => {
  const time = new Time(browser().host)
  time.begin([3, 0, []])
  const rung = []
  time.setTimer(true)(() => rung.push(time.latest), 10)
  const at = [100, 200, 300, 400]
  await replay(
    {
      steps: [
        [3, 0, []],
        ...at.flatMap(ms => [
          [0, ms, []],
          [1, ms + 1, [], 10, ms - 90],
        ]),
      ],
      signs: [],
    },
    {
      repeat: step => step[0] === 1 && time.repeat(step, () => {}),
      ready: ([kind, ms, , wait]) => kind !== 1 || time.rings(ms, wait),
      stray: time.stray.bind(time),
    },
  )
  assert.deepEqual(rung, [101, 201, 301, 401])
})

test('a timer that an edit has taken out says nothing about the others', async () => {
  let asked = 0
  const done = []
  await replay(
    {
      steps: [
        [3, 0, []],
        ...Array.from({ length: 8 }, (_, i) => [1, 100 * i, [], 100, 100 * i]),
        [1, 900, [], 300, 900],
      ],
      signs: [],
    },
    { ready: ([, , , wait]) => wait === 300 && ++asked > 3, repeat: step => done.push(step[3]) },
  )
  assert.deepEqual(done, [300])
})

test('a model that came late is waited for, whatever else an edit has taken out of every frame', async () => {
  const LATE = 400
  const frames = Array.from({ length: LATE }, (_, i) => [0, 16 * (i + 1), [16 * (i + 1)]])
  const signs = frames.map((_, i) => [i + 1, i < LATE - 1 ? 1 : 9, i, 0])
  const last = async (dice, left) => {
    let clock = 0
    let played = 0
    let asked
    const there = () => {
      if (played === LATE - 1) asked ??= clock
      return clock - asked > 3000 ? 9 : 1
    }
    let seen
    await replay(
      { steps: [[3, 0, []], ...frames], signs },
      {
        now: () => (clock += 5),
        signs: () => [there(), dice ? played : 0, 0],
        left: () => left,
        repeat() {
          played++
          seen = there()
        },
      },
    )
    return seen
  }
  assert.equal(await last(true, 0), 9, 'it throws dice in every frame')
  assert.equal(await last(false, 0), 9, 'no more dice')
  assert.equal(await last(true, 1), 9, 'one look less at the clock')
})

test('a hand waits until the game listens for it', async () => {
  let ears = 0
  let slept = 0
  const done = []
  const click = [2, 100, [], { type: 'click', kind: 'MouseEvent', on: 'window', init: {} }]
  await replay(
    {
      steps: [[3, 0, []], click],
      signs: [[1, 0, 0, 2]],
    },
    {
      signs: () => [0, 0, ears],
      sleep: async () => void (++slept > 3 && (ears = 2)),
      repeat: () => done.push(ears),
    },
  )
  assert.deepEqual(done, [2])
})

test('what the page hears while it loads does not end its start', () => {
  const b = browser()
  const time = new Time(b.host)
  time.loading = () => true
  time.now()
  time.heard({ type: 'pointermove', kind: 'PointerEvent', on: 'window', init: {} })
  time.now()
  time.now()
  assert.deepEqual(
    time.steps.map(s => [s[0], s[2].length]),
    [
      [3, 3],
      [2, 0],
    ],
  )
})

test('the game is played on in real time with the agent’s keys, and none of it is recorded', async () => {
  const b = browser()
  const time = new Time(b.host)
  const down = new Set()
  const hands = []
  let x = 0
  let last = time.now()
  let rung = 0
  time.setTimer(true)(() => rung++, 100)
  const loop = () => {
    const now = time.now()
    if (down.has('KeyD')) x += (now - last) / 100
    if (down.has('KeyA')) x -= (now - last) / 100
    last = now
    time.requestFrame(loop)
  }
  time.requestFrame(loop)
  b.pass(500)
  time.hold()
  time.end()
  const [steps, at] = [time.steps.length, time.last]
  rung = 0
  time.recording = false
  time.go()
  const parts = [
    { keys: ['KeyD', 'ShiftLeft'], seconds: 1 },
    { keys: ['ShiftLeft', 'KeyA'], seconds: 1 },
    { keys: [], seconds: 0.5 },
  ]
  let wait = 16
  const out = []
  const game = {
    press(k, is, again) {
      hands.push(`${k} ${again ? 'again' : is}`)
      if (is) down.add(k)
      else down.delete(k)
    },
    stand: () => ({ at: [x, 0, 0], ahead: [0, 0, -1] }),
    show: () => ({ picture: 'p', words: 'w' }),
    frame: async () => b.pass(wait),
    now: () => time.clock,
  }
  await tryOut(parts, game, out)
  const about = (v, wanted, by = 0.5) => assert.ok(Math.abs(v - wanted) < by, `${v} is not about ${wanted}`)
  const [there, back, rest] = out
  about(there.to.at[0], 10)
  about(back.to.at[0], 0)
  about(back.far, 10)
  assert.ok(rest.far < 0.3)
  about((time.last - at) / 1000, 2.5, 0.1)
  about(rung, 25, 2)
  // A keyboard says again and again that the last key is down. One like Shift does not count.
  const again = hands.filter(k => k.endsWith('again'))
  about(again.length, 2 * 12, 6)
  assert.deepEqual([...new Set(again)], ['KeyD again', 'KeyA again'])
  assert.deepEqual(
    hands.filter(k => !again.includes(k)),
    [...['KeyD true', 'ShiftLeft true', 'KeyD false', 'KeyA true', 'ShiftLeft false', 'KeyA false']],
  )
  assert.equal(time.steps.length, steps)

  // The window is out of sight for a while. That is no second of play.
  wait = 60_000
  time.hold()
  const late = []
  const from = time.last
  let n = 0
  const frame = async () => {
    b.pass(n++ ? 16 : wait)
    time.go()
  }
  await tryOut([{ keys: [], seconds: 1 }], { ...game, frame }, late)
  about((time.last - from) / 1000, 1, 0.1)
})

test('what is set to ring later does not ring while the page still loads', async () => {
  const time = new Time(browser().host)
  time.begin([3, 0, []])
  let rung = 0
  time.setTimer(true)(() => rung++, 10)
  let loads = 100
  await replay(
    { steps: [[3, 0, []]], signs: [] },
    { begun: () => loads-- <= 0, ready: () => true, stray: time.stray.bind(time) },
  )
  assert.equal(rung, 0)
})

test('what the game sees on the clock while it draws is not taken back by a pause', () => {
  const b = browser()
  const time = new Time(b.host)
  b.pass(100)
  time.drawing = () => true
  const seen = time.now()
  time.drawing = () => false
  time.hold()
  assert.ok(time.now() >= seen)
  time.go()
  assert.ok(time.now() >= seen)
})

test('nothing rings where no timer is set', () => {
  const time = new Time(browser().host)
  assert.equal(time.rings(), false)
  time.setTimer(false)(() => {}, 5)
  assert.equal(time.rings(), true)
})

test('an error in one callback of the game stops no other', () => {
  const b = browser()
  const time = new Time(b.host)
  let ran = 0
  time.requestFrame(() => {
    throw Error('the game’s own')
  })
  time.requestFrame(() => ran++)
  b.pass(20)
  assert.equal(ran, 1)
  assert.equal(b.errors[0].message, 'the game’s own')
})

test('a cancelled frame, timer or interval does not run', () => {
  const b = browser()
  const time = new Time(b.host)
  let ran = 0
  const second = () => ran++
  let id = 0
  time.requestFrame(() => time.cancelFrame(id))
  id = time.requestFrame(second)
  time.clearTimer(time.setTimer(false)(second, 5))
  const every = time.setTimer(true)(() => (ran += 10) === 30 && time.clearTimer(every), 20)
  b.pass(200)
  assert.equal(ran, 30)
})

test('Date follows the clock of the game and is a Date in every other way', () => {
  let now = 1000
  const Mine = dateOf(Date, () => now)
  assert.equal(Mine.now(), 1000)
  assert.equal(new Mine().getTime(), 1000)
  now = 2500.7
  assert.equal(Mine.now(), 2500)
  assert.equal(new Mine(5).getTime(), 5)
  assert.ok(new Mine() instanceof Date)
  assert.equal(Mine.UTC(2020, 0), Date.UTC(2020, 0))
})

test('the same seed gives the same numbers, spread over 0 to 1', () => {
  const [a, b, other] = [randomFrom(42), randomFrom(42), randomFrom(43)]
  const list = Array.from({ length: 5000 }, a)
  assert.deepEqual(list, Array.from({ length: 5000 }, b))
  assert.notEqual(list[0], other())
  assert.ok(list.every(v => v >= 0 && v < 1))
  assert.ok(Math.abs(list.reduce((s, v) => s + v) / list.length - 0.5) < 0.02)
})

/** A round of a game takes so many frames. Then the game asks for none until a hand begins the next round. `load`: how it
 *  gets that round. */
function rounds(time, life, load = go => go()) {
  const seen = { rounds: 0, frames: 0, left: 0 }
  const loop = () => {
    seen.frames++
    if (--seen.left > 0) time.requestFrame(loop)
  }
  const press = () => {
    if (seen.left > 0) return
    seen.rounds++
    seen.left = life
    load(() => time.requestFrame(loop))
  }
  return { seen, press }
}
/** Plays with the same hands: a round, a rest, and a part of the next round, or as many as there are times. */
function live(life, times = [1600, 800]) {
  const b = browser()
  const time = new Time(b.host)
  const rests = []
  time.before = () => time.waiting || rests.push(time.steps.length)
  const { seen, press } = rounds(time, life)
  const click = { type: 'click', kind: 'MouseEvent', on: '#go', init: {} }
  b.pass(100)
  for (const ms of times) {
    time.heard(click)
    press()
    b.pass(ms)
  }
  time.hold()
  if (!time.waiting) rests.push(time.steps.length)
  return { seen, tape: { steps: time.steps, signs: [], rests, end: { time: time.now() } } }
}
async function edited(tape, life, slow = 0) {
  const later = browser()
  const time = new Time(later.host)
  time.begin(tape.steps[0])
  let clock = 0
  const waiting = []
  const come = () => {
    clock += 5
    for (const w of waiting.splice(0)) w.at <= clock ? w.go() : waiting.push(w)
    return clock
  }
  const load = go => (seen.rounds > 1 && slow ? waiting.push({ at: clock + slow, go }) : go())
  const { seen, press } = rounds(time, life, load)
  const { through } = await replay(tape, {
    now: come,
    repeat: step => time.repeat(step, press),
    ready: step => step[0] === 2 || time.waiting,
    stray: time.stray.bind(time),
  })
  return { ...seen, whole: through === tape.steps.length }
}

test('a round that an edit has made shorter or longer ends when it ends', async () => {
  const { tape, seen } = live(60)
  assert.deepEqual(await edited(tape, 60), { ...seen, whole: true })
  // The hand that begins the next round is still on the tape.
  assert.deepEqual(await edited(tape, 30), { ...live(30).seen, whole: false })
  // The tape has no frames for the rest of the first round. The game gets them all the same.
  const longer = await edited(tape, 80)
  const { frames, left } = live(80).seen
  assert.deepEqual([longer.rounds, longer.whole], [2, true])
  assert.ok(Math.abs(longer.frames - frames) < 3 && Math.abs(longer.left - left) < 3, `${longer.frames}`)
  // The pause comes while the game rests, or the next round has to be fetched first.
  const [short, long] = [live(60, [1600]), live(80, [1600])]
  assert.ok(Math.abs((await edited(short.tape, 80)).frames - long.seen.frames) < 3)
  assert.equal((await edited(tape, 30, 400)).rounds, 2)
  assert.equal((await edited(tape, 30, 400)).frames, live(30).seen.frames)
})

test('a game that had to wait for something and does not any more is not ahead of the hands', async () => {
  const run = (from, n) => Array.from({ length: n }, (_, i) => [0, from + i * (1000 / 60), []])
  const count = async (wait, at = 1100) => {
    let frames = 0
    const steps = [[3, 0, []], ...run(100, 30), [1, at, [], wait, 1100], ...run(1150, 30)]
    await replay({ steps, signs: [], rests: [31] }, { repeat: step => (frames += step[0] === 0) })
    return frames
  }
  assert.equal(await count(0), 60)
  // One that was set long before only happens to ring then.
  assert.equal(await count(600), 60)
  // The next round begins by itself after a while. If the one before it is longer now, it goes on until then.
  // It may be held up, or have been set one frame before the last one, which did nothing any more.
  for (const [wait, at] of [
    [516, 1100],
    [516, 1140],
    [532, 1100],
  ]) {
    const longer = await count(wait, at)
    assert.ok(longer > 85 && longer < 95, `${longer} frames`)
  }
})

test('a rest ends by a timer that any hand in it has set, not only the last one', async () => {
  const key = type => ({ type, code: 'KeyA', key: 'a' })
  const steps = [
    [3, 0, []],
    ...Array.from({ length: 6 }, (_, i) => [0, 100 + i * (1000 / 60), []]),
    [2, 500, [], key('keydown')],
    [2, 600, [], key('keyup')],
    [1, 1500, [], 1000, 1500],
  ]
  let frames = 0
  await replay({ steps, signs: [], rests: [7, 8, 9] }, { repeat: step => (frames += step[0] === 0) })
  assert.ok(frames > 80 && frames < 95, `${frames} frames`)
})

test('a start screen that an edit has made to move does so', async () => {
  const still = live(60, [])
  const time = new Time(browser().host)
  let frames = 0
  const loop = () => {
    frames++
    time.requestFrame(loop)
  }
  const tape = { ...still.tape, end: { time: 1600 } }
  time.begin(tape.steps[0])
  time.requestFrame(loop)
  await replay(tape, {
    repeat: step => time.repeat(step, () => {}),
    ready: () => time.waiting,
    stray: time.stray.bind(time),
  })
  assert.ok(frames > 90 && frames < 100, `${frames} frames in 1.6 s`)
})

test('timers that an edit has moved do not use up the time for its files', async () => {
  // Each rings twice, and the changed game has set none of them. Then a file comes that takes a moment.
  const steps = [[3, 0, []]]
  for (let i = 1; i <= 80; i++) steps.push([1, i * 16, [], 500 + (i >> 1), i * 16])
  const last = steps.push([0, 1400, [1400]]) - 1
  let clock = 0
  let asked
  let seen
  const came = () => asked !== undefined && clock - asked > 300
  await replay(
    { steps, signs: [], files: [[last, 'wave.glb', last - 1]] },
    {
      now: () => (clock += 5),
      ready: ([kind]) => kind !== 1,
      hand(step) {
        if (step === last) asked ??= clock
      },
      coming: () => (came() ? [] : [{ url: 'wave.glb', came: 0, ways: [{ due: [last], since: last - 1 }] }]),
      repeat: () => (seen = came()),
    },
  )
  assert.ok(seen)
})
