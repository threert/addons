import assert from 'node:assert/strict'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Stopped } from '../src/host/agent.ts'
import { Desk } from '../src/host/desk.ts'
import { edit } from '../src/host/edit.ts'

const picture = n => `data:image/jpeg;base64,${Buffer.from(String(n)).toString('base64')}`

/** A desk with a game of one file, an agent that does what `turns` say, and a page that loads the game. `result` says
 *  what that page tells of a load, or nothing if it does not. `at`: the folders of an earlier desk. */
function setup(t, turns, result = () => ({ errors: [] }), at) {
  const root = at?.root ?? mkdtempSync(join(tmpdir(), 'editor-desk-'))
  const home = at?.home ?? mkdtempSync(join(tmpdir(), 'editor-home-'))
  let desk
  t.after(async () => {
    await desk?.close()
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true })
  })
  const file = join(root, 'game.js')
  if (!at) writeFileSync(file, 'let size = 1\n')
  const heard = []
  const seen = []
  let end
  let answers
  const agent = {
    turn({ text, pictures }) {
      heard.push(text)
      seen.push(pictures.map(p => Buffer.from(p, 'base64').toString()))
      const turn = turns.shift()
      return new Promise((done, fail) => {
        end = fail
        answers = done
        const answer = turn({ write: s => writeFileSync(file, s), read: () => readFileSync(file, 'utf8') })
        if (answer) done(answer)
      })
    },
    stop: async () => end?.(new Stopped()),
  }
  let load = 0
  desk = new Desk({
    ...{
      root,
      home,
      work: join(home, 'work'),
      game: '',
      name: 'game',
      agentName: 'test',
      models: true,
      agent,
    },
    source: async a => a,
    changed(state) {
      if (state.load === load) return
      load = state.load
      desk.act({ do: 'tape' })
      desk.forPage()
      const told = result(load)
      if (told) queueMicrotask(() => desk.act({ do: 'loaded', load, ...told }))
    },
  })
  const say = (text, more) => desk.act({ do: 'say', text, pins: [], pictures: [], ...more })
  const until = async stage => {
    while (desk.state.wishes.at(-1)?.stage !== stage) await new Promise(done => setTimeout(done, 2))
    return desk.state.wishes.at(-1)
  }
  /** The agent has heard so many turns. */
  const turned = async n => {
    while (heard.length < n) await new Promise(done => setTimeout(done, 2))
  }
  desk.answer = a => answers(a)
  const files = { read: () => readFileSync(file, 'utf8'), write: s => writeFileSync(file, s) }
  return { desk, heard, seen, say, until, turned, root, home, ...files }
}
const done = say => ({ outcome: 'done', say })
/** A turn that writes a text into the game's file, or one made from the old text. */
const change =
  (text, answer) =>
  ({ read, write }) => {
    write(typeof text === 'function' ? text(read()) : text)
    return answer
  }

test('the agent sees from close by what the creator has pointed at, and what it wants to look at', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  let given
  const pin = (n, more) => ({ n, point: [n, 2, 3], things: [], ...more })
  const { desk, heard, seen, say, until } = setup(
    t,
    [
      change('let size = 2\n', { outcome: 'ask', say: 'Where to?', wants: 'place' }),
      change('let size = 2, x = 7\n', { ...done('There.'), views }),
      () => done('It is there.'),
      change('let size = 3\n', done('Bigger.')),
      () => done('Bigger.'),
    ],
    () => {
      given ??= desk.forPage().spots
      return {
        errors: [],
        off: 0,
        picture: picture('now'),
        near: [1, 2, 9, 0].map(n => ({ n, picture: picture(`near ${n}`) })),
      }
    },
  )
  const pack = { picture: picture('before'), models: {} }
  await say('Move it.', { pins: [pin(1), pin(3, { element: 'a button' })], pack })
  await until('asking')
  await say('Here.', { pins: [pin(2)], pack })
  await until('done')
  assert.deepEqual(given, [{ n: 1, point: [1, 2, 3] }, { n: 2, point: [2, 2, 3] }, ...views])
  assert.match(
    heard[2],
    /The next 2 show from close by what is around mark 1 and mark 2 now\. The one after that shows what you wanted to look at\./,
  )
  assert.deepEqual(seen[2], ['before', 'now', 'near 1', 'near 2', 'near 0'])
  // Another wish has nothing to do with these places.
  await say('Bigger.', { pack })
  await until('done')
  assert.deepEqual(desk.forPage().spots, [])
  assert.deepEqual(seen[4], ['before', 'now'])
  assert.doesNotMatch(heard[4], /close by/)
})

test('several rounds between the creator and the agent are one wish, and one step back', async t => {
  const { desk, heard, say, until, read } = setup(t, [
    change('let size = 2\n', { outcome: 'ask', say: 'Where to?', wants: 'place' }),
    change('let size = 2, x = 7\n', done('It is there now.')),
  ])
  await say('Move it.')
  const asked = await until('asking')
  assert.equal(asked.wants, 'place')
  await say('Here.')
  const wish = await until('done')
  assert.equal(desk.state.wishes.length, 1)
  assert.deepEqual(
    wish.said.map(s => s.text),
    ['Move it.', 'Where to?', 'Here.', 'It is there now.'],
  )
  assert.equal(read(), 'let size = 2, x = 7\n')
  await desk.act({ do: 'undo', id: wish.id })
  assert.equal(read(), 'let size = 1\n')
  await desk.act({ do: 'redo', id: wish.id })
  assert.equal(read(), 'let size = 2, x = 7\n')
  assert.equal(heard.length, 2)
})

test('what goes wrong in the changed game goes back to the agent within the same wish', async t => {
  const { desk, heard, say, until } = setup(
    t,
    [
      change('let size = = 2\n', done('Done.')),
      change('let size = nothing\n', done('Done.')),
      change('let size = 3\n', done('Three times as big.')),
    ],
    load => ({ errors: load === 1 ? ['nothing is not defined'] : [] }),
  )
  await say('Bigger.')
  const wish = await until('done')
  assert.match(heard[1], /game\.js:1: /)
  assert.match(heard[2], /nothing is not defined/)
  assert.equal(wish.open, undefined)
  assert.equal(desk.state.wishes.length, 1)
  assert.equal(wish.said.length, 2, 'the creator hears of the one result')
})

test('an error that the game had before is not the agent’s', async t => {
  const { desk, heard, say, until } = setup(t, [change('let size = 2\n', done('Done.'))], () => ({
    errors: ['old trouble at http://127.0.0.1:5271/game.js?t=12:12:3'],
  }))
  await desk.act({ do: 'loaded', load: 0, errors: ['old trouble at http://127.0.0.1:5271/game.js:9:3'] })
  await say('Bigger.')
  assert.equal((await until('done')).open, undefined)
  assert.equal(heard.length, 1)
})

test('a stopped wish leaves nothing behind and can be brought back', async t => {
  const { desk, say, until, turned, read } = setup(t, [({ write }) => void write('let size = 5\n')])
  await say('Bigger.')
  await turned(1)
  assert.equal(await say('And red.'), 'The agent is still at work.')
  await desk.act({ do: 'stop' })
  const wish = await until('stopped')
  assert.equal(read(), 'let size = 1\n')
  await desk.act({ do: 'redo', id: wish.id })
  assert.equal(read(), 'let size = 5\n')
})

test('the creator’s own work is no part of a wish, and undo does not write over it', async t => {
  const { desk, heard, say, until, read, write } = setup(t, [change(old => `${old}let red\n`, done('Red.'))])
  write('let size = 1 // mine\n')
  await say('Red.')
  const wish = await until('done')
  assert.match(heard[0], /changed files themselves: game\.js/)
  write('let size = 1 // mine\nlet red // too\n')
  assert.match(await desk.act({ do: 'undo', id: wish.id }), /game\.js changed after this/)
  write('let size = 1 // mine\nlet red\n')
  assert.equal(await desk.act({ do: 'undo', id: wish.id }), undefined)
  assert.equal(read(), 'let size = 1 // mine\n')
})

test('an agent that breaks off says so, and what it did can be taken back', async t => {
  const { desk, say, until, read } = setup(t, [
    ({ write }) => {
      write('let size = 9\n')
      throw Error('You have hit your limit.')
    },
  ])
  await say('Bigger.')
  const wish = await until('failed')
  assert.equal(wish.said.at(-1).text, 'You have hit your limit.')
  await desk.act({ do: 'undo', id: wish.id })
  assert.equal(read(), 'let size = 1\n')
})

test('what the creator changes while they are asked stays theirs', async t => {
  const { desk, say, until, read, write } = setup(t, [
    change('let size = 2\n', { outcome: 'ask', say: 'Which red?', wants: 'words' }),
    change(old => `${old}let red\n`, done('Red.')),
  ])
  await say('Bigger and red.')
  await until('asking')
  write('let size = 2 // mine\n')
  await say('Dark.')
  const wish = await until('done')
  assert.match(await desk.act({ do: 'undo', id: wish.id }), /game\.js changed after this/)
  assert.equal(read(), 'let size = 2 // mine\nlet red\n')
})

test('the agent sees what came of it, and may go over it once', async t => {
  const { heard, seen, say, until, read } = setup(
    t,
    [change('let size = 20\n', done('Twenty times.')), change('let size = 2\n', done('Twice as big.'))],
    load => ({ errors: [], picture: picture(`after ${load}`) }),
  )
  await say('Bigger.', { pack: { picture: picture('before'), models: {} } })
  const wish = await until('done')
  assert.deepEqual(seen, [['before'], ['before', 'after 1']])
  assert.equal(heard.length, 2)
  assert.equal(wish.said.at(-1).text, 'Twice as big.')
  assert.equal(read(), 'let size = 2\n')
})

test('what the agent mends after its look is loaded and checked like everything else', async t => {
  const pack = { moment: undefined, picture: picture('before'), models: {} }
  const loads = []
  const turns = [
    change('let size = 2\n', done('Bigger.')),
    change('let size = \n', done('Bigger still.')),
    change('let size = 3\n', done('Three times as big.')),
  ]
  const { heard, say, until, read } = setup(t, turns, load => {
    loads.push(load)
    return { errors: [], picture: picture('after') }
  })
  await say('Bigger.', { pack })
  const wish = await until('done')
  assert.match(heard[1], /The first picture is from before/)
  assert.match(heard[2], /Something went wrong/)
  assert.deepEqual(
    [loads, read(), wish.open],
    [[1, 2], 'let size = 3\n', undefined],
    'the broken one never got to the game',
  )
})

test('the agent hears when the changed game stands somewhere else', async t => {
  const pack = { moment: undefined, picture: picture('before'), models: {} }
  const turns = [change('let size = 2\n', done('Bigger.')), () => done('Bigger.')]
  const { heard, say, until } = setup(t, turns, () => ({ errors: [], off: 99, picture: picture('after') }))
  await say('Bigger.', { pack })
  await until('done')
  assert.match(heard[1], /stands 99\.0 away/)
})

test('what the creator does while the game is tried stays theirs', async t => {
  const { desk, root, say, until, read } = setup(
    t,
    [change('let size = 2\n', done('Bigger.'))],
    () => undefined,
  )
  await say('Bigger.')
  await until('trying')
  writeFileSync(join(root, 'mine.js'), 'let mine\n')
  await desk.act({ do: 'stop' })
  assert.deepEqual([read(), readFileSync(join(root, 'mine.js'), 'utf8')], ['let size = 1\n', 'let mine\n'])
})

test('a wish that is stopped while the game is tried is not finished by a late answer', async t => {
  const { desk, say, until, read } = setup(t, [change('let size = 2\n', done('Done.'))], () => undefined)
  await say('Bigger.')
  await until('trying')
  await desk.act({ do: 'loaded', load: 0, errors: [] })
  assert.equal(desk.state.wishes[0].stage, 'trying', 'an earlier game says nothing about this one')
  await desk.act({ do: 'stop' })
  await desk.act({ do: 'loaded', load: 1, errors: [] })
  assert.equal((await until('stopped')).undone, true)
  assert.equal(read(), 'let size = 1\n')
})

test('a wish outlives the end of the editor', async t => {
  const first = setup(t, [({ write }) => void write('let size = 5\n')])
  await first.say('Bigger.')
  await first.turned(1)
  // The process is gone in the middle of the wish.
  const { desk } = setup(t, [], undefined, first)
  const [wish] = desk.state.wishes
  assert.deepEqual([wish.stage, wish.undone, wish.changes.map(c => c.path)], ['failed', false, ['game.js']])
  assert.equal(wish.said.at(-1).text, 'The editor ended in the middle of this.')
  await desk.act({ do: 'undo', id: wish.id })
  assert.equal(first.read(), 'let size = 1\n')
})

test('an agent that did not hear the beginning of a wish is told it', async t => {
  const first = setup(t, [change('let size = 5\n', done('Bigger.'))])
  await first.say('Bigger.')
  await first.until('done')
  const { desk, heard, say, until } = setup(
    t,
    [change('let size = 6\n', done('Bigger still.')), () => done('Yes.')],
    undefined,
    first,
  )
  await say('More.', { on: true })
  await until('done')
  assert.match(
    heard[0],
    /has changed game\.js\. [\s\S]*The creator: Bigger\.\nYou: Bigger\.\n[\s\S]*The creator says: More\./,
  )
  await say('Really?', { on: true })
  await until('done')
  assert.doesNotMatch(heard[1], /goes on with/)
  assert.equal(desk.state.wishes.length, 1)
})

test('what the creator does after the end of the editor is not taken for the agent’s', async t => {
  const turn = change('let size = 5\n', { outcome: 'ask', say: 'Where?', wants: 'place', choices: [] })
  const first = setup(t, [turn])
  await first.say('Bigger.')
  await first.until('asking')
  first.write('let size = 5\nlet mine\n')
  const { desk } = setup(t, [], undefined, first)
  await desk.act({ do: 'stop' })
  assert.match(desk.state.wishes[0].open[0], /game\.js changed meanwhile/)
  assert.equal(first.read(), 'let size = 5\nlet mine\n')
})

test('one can still go on with a wish if a file changed by hand is in the way of its last round', async t => {
  const { desk, say, until, write, read } = setup(t, [
    change('let size = 5\n', done('Bigger.')),
    change('let size = 6\n', { outcome: 'ask', say: 'Where?', wants: 'place', choices: [] }),
    change('let size = 7\n', done('There.')),
  ])
  await say('Bigger.')
  await until('done')
  await say('More.', { on: true })
  await until('asking')
  write('let size = 6\nlet mine\n')
  await desk.act({ do: 'stop' })
  assert.match(desk.state.wishes[0].open[0], /game\.js changed meanwhile/)
  assert.equal(read(), 'let size = 6\nlet mine\n')
  await say('Over there.', { on: true })
  await until('done')
  assert.equal(desk.state.wishes.length, 1)
})

test('a question outlives the end of the editor', async t => {
  const first = setup(t, [
    change('let size = 5\n', { outcome: 'ask', say: 'Where?', wants: 'place', choices: [] }),
  ])
  const things = [{ path: ['tree'], made: [], by: 'pixel' }]
  await first.say('Bigger, and over there.', { pins: [{ n: 1, point: [1, 2, 3], things }] })
  await first.until('asking')
  await first.desk.close()
  const { desk, heard, say, until } = setup(
    t,
    [change('let size = 5, x = 7\n', done('It is there.'))],
    undefined,
    first,
  )
  assert.equal(desk.state.wishes[0].wants, 'place')
  await say('Here.')
  await until('done')
  assert.match(heard[0], /You: Where\?\n[\s\S]*The creator says: Here\.$/)
  assert.match(heard[0], /Mark 1: the point \(1, 2, 3\).*tree/, 'and what they had shown')
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(first.read(), 'let size = 1\n')
})

test('what somebody does days after the editor broke off is theirs', async t => {
  const first = setup(t, [({ write }) => void write('let size = 5\n')])
  await first.say('Bigger.')
  await first.turned(1)
  // As if this process had been killed two days ago, and the game had been worked on since.
  const home = mkdtempSync(join(tmpdir(), 'editor-home-'))
  cpSync(first.home, home, { recursive: true })
  const then = new Date(Date.now() - 2 * 24 * 3600e3)
  utimesSync(join(home, 'wishes.json'), then, then)
  writeFileSync(join(first.root, 'boss.js'), 'let boss\n')
  const { desk } = setup(t, [], undefined, { root: first.root, home })
  assert.deepEqual(desk.state.wishes[0].changes, [])
  assert.equal(desk.state.wishes[0].stage, 'failed')
})

test('one game is open in one editor', async t => {
  const root = mkdtempSync(join(tmpdir(), 'editor-desk-'))
  const home = mkdtempSync(join(tmpdir(), 'editor-home-'))
  t.after(() => [root, home].forEach(d => rmSync(d, { recursive: true, force: true })))
  writeFileSync(join(root, 'index.html'), '<p>A game')
  const options = {
    target: root,
    home,
    port: 5490,
    setup: { agent: 'claude', programs: [] },
    agent: { turn: async () => done(''), stop: async () => {} },
  }
  const first = await edit(options)
  try {
    await assert.rejects(edit(options), /open in another editor/)
    // Another process has it.
    writeFileSync(join(home, 'open'), String(process.ppid))
    await assert.rejects(edit(options), /open in another editor/)
  } finally {
    await first.close()
  }
  // That process has ended without a word.
  writeFileSync(join(home, 'open'), '999999')
  await (await edit(options)).close()
})

test('the only page of a folder is the game, whatever its name', async t => {
  const root = mkdtempSync(join(tmpdir(), 'editor-desk-'))
  const home = mkdtempSync(join(tmpdir(), 'editor-home-'))
  t.after(() => [root, home].forEach(d => rmSync(d, { recursive: true, force: true })))
  const start = () =>
    edit({ target: root, home, port: 5494, setup: { agent: 'claude', programs: [] }, agent: { stop() {} } })
  await assert.rejects(start(), /no page\. Name the folder/)
  writeFileSync(join(root, 'my game.htm'), '<p>A game')
  const running = await start()
  assert.match(running.game, /\/my%20game\.htm$/)
  assert.match((await fetch(running.game)).headers.get('content-type'), /html/)
  await running.close()
  writeFileSync(join(root, 'about.html'), '<p>About')
  await assert.rejects(start(), /several pages\. Name the folder/)
})

test('the creator goes on with a finished wish, and it is still one step back', async t => {
  const { desk, say, until, read } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    change('let size = 3\n', done('Bigger still.')),
    change('let size = 3, red\n', done('Red.')),
  ])
  await say('Bigger.')
  await until('done')
  await say('More.', { on: true })
  const wish = await until('done')
  assert.deepEqual([desk.state.wishes.length, wish.said.length, read()], [1, 4, 'let size = 3\n'])
  await say('Red.')
  await until('done')
  await desk.act({ do: 'undo', id: 2 })
  assert.equal(read(), 'let size = 3\n', 'without that word it is a wish of its own')
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let size = 1\n')
  assert.equal(await say('More.', { on: true }), undefined)
  await until('failed').catch(() => {})
  assert.equal(desk.state.wishes.length, 3, 'nobody goes on with what is taken back')
})

test('what comes to nothing does not cost what was finished before', async t => {
  const { desk, heard, say, until, turned, read } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    ({ write }) => void write('let size = = half\n'),
    ({ write }) => {
      write('let size = = again\n')
      throw Error('You have hit your limit.')
    },
    () => done('Yes.'),
  ])
  await say('Bigger.')
  await until('done')
  await say('A bit more.', { on: true })
  await turned(2)
  await desk.act({ do: 'stop' })
  const [wish] = desk.state.wishes
  assert.deepEqual([wish.stage, wish.undone, read()], ['done', false, 'let size = 2\n'])
  await say('And now?', { on: true })
  await until('failed')
  assert.match(heard[2], /dropped this: "A bit more\."/)
  assert.equal(read(), 'let size = = again\n', 'they may go on where the agent broke off')
  await desk.act({ do: 'undo', id: 1 })
  assert.deepEqual([wish.stage, wish.undone, read()], ['done', false, 'let size = 2\n'])
  await desk.act({ do: 'undo', id: 1 })
  assert.deepEqual([wish.undone, read()], [true, 'let size = 1\n'])
  await desk.act({ do: 'redo', id: 1 })
  assert.equal(read(), 'let size = 2\n')
})

test('the agent hears that its question is dropped', async t => {
  const { desk, heard, say, until } = setup(t, [
    () => ({ outcome: 'ask', say: 'Where should the tree stand?', wants: 'place' }),
    () => done('Darker.'),
  ])
  await say('Plant a tree.')
  await until('asking')
  await desk.act({ do: 'stop' })
  assert.equal(desk.state.load, 0, 'nothing has changed, so nothing is loaded')
  await say('Make the sky darker.')
  await until('done')
  assert.match(heard[1], /dropped this: "Plant a tree\."[\s\S]*The creator says: Make the sky darker\.$/)
})

test('what was changed along with a question is tried, too', async t => {
  const { desk, heard, say, until } = setup(t, [
    change('let size = = 2\n', { outcome: 'ask', say: 'Is that enough?', wants: 'words', choices: ['Yes'] }),
    () => done('It is twice as big.'),
    change('let size = 2\n', done('It is twice as big.')),
  ])
  await say('Bigger.')
  await until('asking')
  await say('Yes')
  assert.equal((await until('done')).open, undefined)
  assert.match(heard[2], /game\.js:1: /)
  assert.equal(desk.state.load, 1)
})

test('an old error that nobody had seen yet is laid to the agent only once', async t => {
  const { heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => done('That was there before.'),
      change('let size = 3\n', done('Bigger still.')),
    ],
    () => ({ errors: ['no such sound: 7'] }),
  )
  await say('Bigger.')
  assert.deepEqual((await until('done')).open, ['no such sound: 7'])
  await say('Bigger still.')
  assert.equal((await until('done')).open, undefined)
  assert.equal(heard.length, 3)
})

test('a question about a wish that still has an error is only answered', async t => {
  const { desk, heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => done('It misses a sound.'),
      () => done('The file 7 is not there.'),
    ],
    () => ({ errors: ['no such sound: 7'] }),
  )
  await say('Bigger.')
  await until('done')
  const { load } = desk.state
  await say('Why does it say that?', { on: true })
  const wish = await until('done')
  assert.deepEqual([heard.length, desk.state.load], [3, load])
  assert.match(heard[2], /still wrong with it:\nno such sound: 7/)
  assert.deepEqual([wish.said.at(-1).text, wish.open], ['The file 7 is not there.', ['no such sound: 7']])
})

test('what a failed wish leaves broken is not how the game always was', async t => {
  const wrong = () => ({ errors: ['size is not defined'] })
  const { desk, heard, say, until } = setup(
    t,
    [
      ({ write }) => {
        write('size = 9\n')
        throw Error('You have hit your limit.')
      },
      change('size = 8\n', done('Bigger.')),
      change('let size = 8\n', done('Bigger.')),
    ],
    load => (load < 3 ? wrong() : { errors: [] }),
  )
  await say('Bigger.')
  await until('failed')
  await new Promise(done => setTimeout(done, 5))
  await say('Again.', { on: true })
  const wish = await until('done')
  assert.match(heard[2], /size is not defined/)
  assert.deepEqual([wish.open, desk.state.wishes.length], [undefined, 1])
})

test('new type errors are told apart from old ones, also from those the creator has made meanwhile', async t => {
  const { root, heard, say, until } = setup(t, [
    change('BAD1\n', done('Done.')),
    change('let fine\n', done('Done.')),
  ])
  // A type check that takes each word BAD for an error, and that would mix up two runs at a time.
  const tsc = `
    const { existsSync, readdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
    if (existsSync('.runs')) console.log('two.js(1,1): error TS1: Two at once.')
    writeFileSync('.runs', '')
    for (const f of readdirSync('.').filter(f => f.endsWith('.js')))
      for (const [i] of readFileSync(f, 'utf8').matchAll(/BAD\\d/g).map((m, i) => [i, m])) console.log(f + '(1,' + i + '): error TS2: ' + readFileSync(f, 'utf8').trim())
    setTimeout(() => rmSync('.runs'), 60)`
  mkdirSync(join(root, 'node_modules/typescript/bin'), { recursive: true })
  writeFileSync(join(root, 'node_modules/typescript/bin/tsc'), tsc)
  writeFileSync(join(root, 'tsconfig.json'), '{}')
  writeFileSync(join(root, 'mine.js'), 'BAD7')
  await say('Do it.')
  const wish = await until('done')
  assert.match(heard[1], /game\.js\(1,0\): error TS2: BAD1/)
  assert.doesNotMatch(heard[1], /mine\.js\(|Two at once/)
  assert.equal(wish.open, undefined)
})

test('a type error that an earlier wish has left is still its own when it moves to another line', async t => {
  const { root, desk, say, until } = setup(t, [
    change('BAD\n', done('Done.')),
    () => done('I can’t mend it.'),
    change('let more\nBAD\n', done('Done.')),
    change('let more\nlet less\nBAD\n', done('Done.')),
  ])
  const bin = join(root, 'node_modules/typescript/bin')
  mkdirSync(bin, { recursive: true })
  const tsc = `
    const line = require('node:fs').readFileSync('game.js', 'utf8').split('\\n').indexOf('BAD') + 1
    if (line) console.log('game.js(' + line + ',1): error TS2: BAD')`
  writeFileSync(join(bin, 'tsc'), tsc)
  writeFileSync(join(root, 'tsconfig.json'), '{}')
  await say('One.')
  const wish = await until('done')
  const left = ['game.js(1,1): error TS2: BAD']
  assert.deepEqual(wish.open, left)
  await say('Two.')
  assert.equal((await until('done')).open, undefined)
  assert.deepEqual(desk.state.wishes[0].open, left)
  // Without an answer nobody knows.
  writeFileSync(join(bin, 'tsc'), 'process.kill(process.pid)')
  await say('Three.')
  await until('done')
  assert.deepEqual(desk.state.wishes[0].open, left)
})

test('what goes wrong with half a change is nothing that the creator has met', async t => {
  let desk
  const all = setup(t, [
    ({ write }) => {
      write('let size =')
      desk.act({ do: 'loaded', load: 0, errors: ['Unexpected end of input'] })
      write('let size = 2\n')
      return done('Done.')
    },
    () => done('Seen.'),
  ])
  desk = all.desk
  await all.say('Bigger.')
  assert.equal((await all.until('done')).open, undefined)
  await all.say('And now?')
  await all.until('done')
  assert.equal(all.heard.length, 2)
  assert.doesNotMatch(all.heard.join(), /Unexpected end/)
})

test('a wish of which nothing could be taken back is not told as taken back', async t => {
  const { root, desk, say, until } = setup(t, [
    () => {
      writeFileSync(join(root, 'list.log.js'), '2')
      return { outcome: 'ask', say: 'Which one?' }
    },
  ])
  writeFileSync(join(root, 'list.log.js'), '1')
  writeFileSync(join(root, '.gitignore'), 'list.log.js')
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
  desk.history.look()
  await say('Make a list.')
  await until('asking')
  writeFileSync(join(root, 'list.log.js'), '3')
  await desk.act({ do: 'stop' })
  const wish = await until('stopped')
  assert.ok(!wish.undone)
  assert.match(wish.said.at(-1).text, /list\.log\.js/)
})

test('the game’s page can’t choose where a model file goes', async t => {
  const { heard, home, say, until } = setup(t, [() => done('Seen.')])
  const models = { 1: 'AAAA', '../../escaped': 'AAAA', '/../../escaped': 'AAAA', 2: 'AAAA' }
  await say('What is it?', {
    pins: [1, '/../../escaped'].map(n => ({ n, pixel: [0, 0], things: [] })),
    pack: { models },
  })
  await until('done')
  assert.deepEqual(
    readdirSync(join(home, 'work')).filter(f => f.endsWith('.glb')),
    ['wish-1-mark-1.glb'],
  )
  assert.match(heard[0], /wish-1-mark-1\.glb/)
})

test('each game keeps its own ports, and none has those of another', async t => {
  const all = mkdtempSync(join(tmpdir(), 'editor-desk-'))
  t.after(() => rmSync(all, { recursive: true, force: true }))
  const at = (...path) => join(all, ...path)
  for (const d of ['game', 'homes/one', 'homes/two']) mkdirSync(at(d), { recursive: true })
  writeFileSync(at('game/index.html'), '<p>A game')
  const said = []
  const open = async () => {
    const editor = await edit({
      ...{ target: at('game'), home: at('homes/one'), log: l => said.push(l) },
      setup: { agent: 'claude', programs: [] },
      agent: { turn: async () => done(''), stop: async () => {} },
    })
    const url = new URL(editor.game)
    await editor.close()
    return Number(url.port)
  }
  const port = () => Number(readFileSync(at('homes/one/port'), 'utf8'))
  await open()
  const first = port()
  // Another game is there with the same ones.
  writeFileSync(at('homes/two/port'), String(first))
  rmSync(at('homes/one/port'))
  await open()
  assert.equal(port(), first + 2)
  rmSync(at('homes/two'), { recursive: true })
  await open()
  assert.equal(port(), first + 2, 'it stays where the browser has kept what it saves')
  // Something else is there today.
  const other = createServer().listen(first + 3, '127.0.0.1')
  await once(other, 'listening')
  said.length = 0
  assert.notEqual(await open(), first + 3)
  assert.match(said.join('\n'), /is taken by something else/)
  other.close()
})

test('what the creator did by hand before they went on is still there after a stop', async t => {
  const { desk, say, until, turned, read, write } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    ({ write }) => void write('let size = 3\n'),
  ])
  await say('Bigger.')
  await until('done')
  write('let size = 2 // mine\n')
  await say('More.', { on: true })
  await turned(2)
  await desk.act({ do: 'stop' })
  assert.equal(read(), 'let size = 2 // mine\n')
  assert.match(await desk.act({ do: 'undo', id: 1 }), /game\.js changed after this/)
})

test('an error that comes up when the creator plays on is told with their next words', async t => {
  const { desk, heard, say, until } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    change('let size = 3\n', done('Bigger still.')),
  ])
  await desk.act({ do: 'loaded', load: 0, errors: ['old trouble'] })
  await say('Bigger.')
  await until('done')
  for (let i = 0; i < 2; i++)
    await desk.act({ do: 'loaded', load: 1, errors: ['old trouble', 'size is too large'] })
  await say('More.')
  await until('done')
  assert.equal(heard[1].match(/as the creator played on/g).length, 1)
  assert.match(heard[1], /said this as the creator played on: size is too large\n/)
  assert.doesNotMatch(heard[1], /old trouble/)
})

test('what a later wish has built on is taken back after it', async t => {
  const { desk, say, until, read } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    change('let size = 2, red\n', done('Red.')),
    change('let size = 2\n', done('Not red.')),
  ])
  for (const text of ['Bigger.', 'Red.', 'Not red.']) {
    await say(text)
    await until('done')
  }
  // The file is what the first wish made of it, but two others have gone over it.
  assert.match(await desk.act({ do: 'undo', id: 1 }), /game\.js changed after this\. Undo what came later/)
  for (const id of [3, 2, 1]) assert.equal(await desk.act({ do: 'undo', id }), undefined)
  assert.equal(read(), 'let size = 1\n')
})

/** What the page tells of a trial. */
const tried = (keys, far, more) => ({
  ...{ keys, seconds: 2, far, words: 'Speed 3', picture: picture(`with ${keys}`) },
  ...{ from: { at: [0, 1, 0], ahead: [0, 0, -1] }, to: { at: [far, 1, 0], ahead: [0, 0, -1] } },
  ...more,
})
const pack = { picture: picture('before'), models: {} }

test('the agent sees its change in play, may mend it and tries again', async t => {
  const play = [{ keys: ['KeyS'], seconds: 2 }]
  const plays = []
  const { desk, heard, seen, say, until, read } = setup(
    t,
    [
      change('let size = 2\n', { ...done('It comes free.'), play }),
      change('let size = 3\n', { ...done('It comes free now.'), play }),
      ...Array(4).fill(() => ({ ...done('With another key, too.'), play: [{ keys: ['KeyW'], seconds: 2 }] })),
      () => ({ ...done('It comes free now.'), play }),
    ],
    load => ({ errors: [], picture: picture(`after ${load}`), tried: [tried(['KeyS'], load - 1)] }),
  )
  const { forPage } = desk
  desk.forPage = function () {
    const page = forPage.call(this)
    plays.push(page.play)
    assert.equal(forPage.call(this).play, page.play, 'Vite may load the page once more on its way')
    return page
  }
  await say('It is stuck.', { pack })
  const wish = await until('done')
  assert.match(heard[1], /KeyS down for 2 s, picture 3\. The camera is at \(0, 1, 0\).*Speed 3/)
  assert.match(heard[1], /give "views" or "play" again/)
  assert.match(heard[2], /That is 1 from where it was/)
  assert.match(heard[6], /There are no more trials/)
  assert.deepEqual(seen[1], ['before', 'after 1', 'with KeyS'])
  assert.deepEqual([heard.length, plays.length, read()], [7, 6, 'let size = 3\n'])
  assert.deepEqual([wish.said.at(-1).text, wish.stage], ['It comes free now.', 'done'])
})

test('what goes wrong while the agent tries its change comes back with what it saw', async t => {
  const play = [{ keys: ['Space'], seconds: 1 }]
  const { heard, seen, say, until } = setup(
    t,
    [
      change('let size = 2\n', { ...done('It jumps.'), play }),
      change('let size = 3\n', { ...done('It jumps.'), play }),
      () => done('It jumps.'),
    ],
    load => ({
      errors: load === 1 ? ['jump is not defined'] : [],
      picture: picture(`after ${load}`),
      tried: load === 1 ? [tried(['Space'], 0)] : [],
    }),
  )
  await say('Let me jump.', { pack })
  assert.equal((await until('done')).open, undefined)
  assert.match(heard[1], /jump is not defined[\s\S]*Space down for 2 s, picture 3/)
  assert.deepEqual(seen[1], ['before', 'after 1', 'with Space'])
  assert.match(heard[2], /could not be played/)
})

test('a trial tells the agent something even if there is no picture, or the game did not get there', async t => {
  const play = [{ keys: ['KeyS'], seconds: 2 }]
  const results = [
    { errors: [], off: 0, tried: [tried(['KeyS'], 4, { picture: undefined })] },
    { errors: [], missed: 0, picture: picture('stuck') },
  ]
  const { heard, seen, say, until, desk } = setup(
    t,
    [
      () => ({ ...done('It is stuck here.'), play }),
      change('let size = 2\n', { ...done('It comes free.'), play }),
      () => done('It comes free.'),
    ],
    load => results[load - 1],
  )
  await say('It is stuck.', { pack })
  await until('done')
  assert.match(
    heard[1],
    /as it was, as you have changed nothing yet.*There is no picture of it[\s\S]*KeyS down for 2 s\./,
  )
  assert.deepEqual(seen[1], [])
  assert.match(heard[2], /did not get to the moment[\s\S]*could not be played/)
  assert.deepEqual(seen[2], ['before', 'stuck'])
  assert.equal(desk.state.load, 2)
})

test('an error that asks for another trial is still the agent’s', async t => {
  const play = [{ keys: ['KeyS'], seconds: 2 }]
  const { heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', { ...done('Bigger.'), play }),
      () => ({ ...done('Let me see.'), play }),
      () => done('I can’t mend it.'),
    ],
    () => ({ errors: ['jump is not defined'], tried: [tried(['KeyS'], 1)] }),
  )
  await say('Bigger.', { pack })
  assert.deepEqual((await until('done')).open, ['jump is not defined'])
  for (const text of heard.slice(1)) assert.match(text, /jump is not defined/)
  assert.equal(heard.length, 3)
})

test('errors that come up while the agent looks at the result go to it, too', async t => {
  const { desk, heard, say, until, turned } = setup(
    t,
    [change('let size = 2\n', done('Bigger.')), () => undefined, change('let size = 3\n', done('Bigger.'))],
    load => ({ errors: [], picture: picture(`after ${load}`) }),
  )
  await say('Bigger.', { pack })
  await turned(2)
  const { load } = desk.state
  for (let i = 0; i < 2; i++) await desk.act({ do: 'loaded', load, errors: ['jump is not defined'] })
  desk.answer(done('Bigger.'))
  await turned(3)
  assert.equal(heard[2].match(/jump is not defined/g).length, 1)
  assert.equal((await until('done')).open, undefined)
})

test('the agent hears when the creator has moved on in the changed game', async t => {
  const play = [{ keys: ['KeyS'], seconds: 2 }]
  const { desk, heard, seen, say, until, turned } = setup(
    t,
    [change('let size = 2\n', done('Bigger.')), () => undefined, () => done('Bigger.')],
    load => ({ errors: [], picture: picture(`after ${load}`), tried: [tried(['KeyS'], 1)] }),
  )
  await say('Bigger.', { pack })
  await turned(2)
  assert.doesNotMatch(heard[1], /has moved on/)
  await desk.act({ do: 'tape', picture: picture('elsewhere') })
  desk.answer({ ...done('Bigger.'), play })
  await until('done')
  assert.match(heard[2], /before this last try. The creator has moved on/)
  assert.deepEqual(seen[2].slice(0, 2), ['elsewhere', 'after 2'])
})

test('what an undo breaks in another wish is not how the game always was', async t => {
  const { desk, root, heard, say, until } = setup(t, [
    ({ write }) => {
      write('import "./red.js"\n')
      return done('Red.')
    },
    change('let size = 2\n', done('Bigger.')),
    () => done('Yes.'),
  ])
  writeFileSync(join(root, 'red.js'), '')
  for (const text of ['Red.', 'Bigger.']) {
    await say(text)
    await until('done')
  }
  await desk.act({ do: 'undo', id: 2 })
  await desk.act({ do: 'loaded', load: desk.state.load, errors: ['red.js is not there'] })
  await say('Well?')
  await until('done')
  assert.match(heard[2], /as the creator played on: red\.js is not there/)
})

test('what a full disk did not let the editor write down is written down before anything else happens', async t => {
  const { desk, say, until, read, home, root } = setup(t, [change('let size = 2\n', done('Bigger.'))])
  const { history } = desk
  const { keep } = history
  history.keep = () => {
    throw Error('ENOSPC: no space left on device')
  }
  await say('Bigger.')
  const wish = await until('failed')
  assert.match(wish.said.at(-1).text, /no space left/)
  assert.match(await desk.act({ do: 'undo', id: 1 }), /could not be written down: ENOSPC/)
  assert.equal(await say('More.', { on: true }), await desk.act({ do: 'undo', id: 1 }))
  // Also by the next editor, if this one ends.
  assert.ok(JSON.parse(readFileSync(join(home, 'wishes.json'), 'utf8'))[0].unkept > Date.now() - 60e3)
  await new Promise(done => setTimeout(done, 20))
  writeFileSync(join(root, 'mine.js'), 'let mine\n')
  history.keep = keep
  assert.equal(await desk.act({ do: 'undo', id: 1 }), undefined)
  assert.equal(read(), 'let size = 1\n')
  assert.equal(readFileSync(join(root, 'mine.js'), 'utf8'), 'let mine\n', 'made since, by somebody else')
})

test('a look at how the game is now does not take the place of the look at the change', async t => {
  const play = [{ keys: ['KeyS'], seconds: 2 }]
  const { heard, say, until } = setup(
    t,
    [
      () => ({ ...done('It is stuck here.'), play }),
      change('let size = 2\n', done('It comes free.')),
      () => done('It comes free.'),
    ],
    load =>
      [
        { errors: [], off: 0, tried: [tried(['KeyS'], 0)] },
        { errors: [], missed: 0 },
      ][load - 1],
  )
  await say('It is stuck.', { pack })
  await until('done')
  assert.match(heard[2], /with your change, but it did not get to the moment/)
})

test('the agent stops playing when the creator says so, even if it has changed nothing', async t => {
  const play = [{ keys: ['KeyS'], seconds: 8 }]
  const { desk, say, until } = setup(t, [() => ({ ...done('Let me see.'), play })], () => undefined)
  await say('It is stuck.', { pack })
  await until('trying')
  await desk.act({ do: 'stop' })
  assert.equal(desk.state.load, 2, 'the page that plays goes')
  assert.equal(desk.forPage().play, undefined)
})

test('what the game says while the agent looks is not lost when it goes on', async t => {
  const { desk, heard, say, until, turned } = setup(
    t,
    [change('let size = 2\n', done('Bigger.')), () => undefined, () => done('Bigger.')],
    load => ({ errors: [], picture: picture(`after ${load}`), tried: [tried(['KeyS'], 1)] }),
  )
  await say('Bigger.', { pack })
  await turned(2)
  await desk.act({ do: 'loaded', load: desk.state.load, errors: ['jump is not defined'] })
  desk.answer({ ...done('Bigger.'), play: [{ keys: ['KeyS'], seconds: 2 }] })
  await until('done')
  assert.match(heard[2], /as the creator played on: jump is not defined/)
})

test('what goes wrong while the agent answers a question is nothing for it to mend', async t => {
  const { desk, heard, say, until, turned } = setup(t, [
    change('let size = 2\n', done('Bigger.')),
    () => undefined,
    () => done('Smaller it stays.'),
  ])
  await say('Bigger.')
  await until('done')
  await say('Which key opens the door?')
  await turned(2)
  await desk.act({ do: 'loaded', load: desk.state.load, errors: ['jump is not defined'] })
  desk.answer(done('The E key.'))
  const { said, open } = await until('done')
  assert.deepEqual([said.at(-1).text, open, heard.length], ['The E key.', undefined, 2])
  await say('Go on.')
  await until('done')
  assert.match(heard[2], /as the creator played on: jump is not defined/)
})

test('an error that was mended and comes again is the new wish’s', async t => {
  const wrong = [1, 2, 3, 4, 5, 6, 7, 9]
  const { heard, say, until } = setup(
    t,
    [
      ...[2, 3, 4, 5, 6, 7, 8].map(n => change(`let size = ${n}\n`, done('I can’t mend it.'))),
      change('let size = 9\n', done('Mended.')),
      change('let size = 10\n', done('Bigger.')),
      change('let size = 11\n', done('Bigger.')),
    ],
    load => ({ errors: wrong.includes(load) ? ['jump is not defined'] : [] }),
  )
  for (const [text, open] of [['Bigger.', ['jump is not defined']], ['Mend it.'], ['Bigger.']]) {
    await say(text)
    assert.deepEqual((await until('done')).open, open)
  }
  assert.match(heard[9], /jump is not defined/)
  assert.equal(heard.length, 10)
})

test('a trial that could not be played, as there is no way back, is told as well', async t => {
  const { heard, say, until, read } = setup(t, [
    () => ({ ...done('Let me see how it is now.'), play: [{ keys: ['Space'], seconds: 1 }] }),
    change('let size = 2\n', done('Bigger.')),
  ])
  await say('Bigger.', { pack })
  await until('done')
  assert.match(heard[1], /did not get to the moment[\s\S]*could not be played/)
  assert.equal(read(), 'let size = 2\n')
})

test('what an earlier wish has broken comes up while the agent works on the next one', async t => {
  const { desk, heard, say, until, turned } = setup(
    t,
    [change('let size = 2\n', done('Bigger.')), () => undefined, () => done('I can’t mend it.')],
    load => ({ errors: load === 2 ? ['jump is not defined'] : [] }),
  )
  await say('Bigger.')
  await until('done')
  await say('What is that?')
  await turned(2)
  await desk.act({ do: 'loaded', load: 1, errors: ['jump is not defined'] })
  desk.answer({ ...done('Let me see.'), play: [{ keys: [], seconds: 1 }] })
  assert.deepEqual((await until('done')).open, ['jump is not defined'])
  assert.match(heard[2], /jump is not defined/)
})

test('an answer that comes after its question was dropped is no new wish', async t => {
  const { desk, say, until } = setup(t, [() => ({ outcome: 'ask', say: 'Shall I remove the trees?' })])
  await say('Plant a forest.')
  const { id } = await until('asking')
  await desk.act({ do: 'stop' })
  assert.equal(await say('Yes', { to: id }), 'That question is over.')
  assert.equal(desk.state.wishes.length, 1)
})

test('an old error is known again, whatever name the browser has made up in it', async t => {
  const blob = n => `Couldn't load texture blob:http://127.0.0.1:5271/0000000${n}-abcd-4bcd-8bcd-0123456789ab`
  const { desk, heard, say, until } = setup(t, [change('let size = 2\n', done('Bigger.'))], () => ({
    errors: [blob(2)],
  }))
  await desk.act({ do: 'loaded', load: 0, errors: [blob(1)] })
  await say('Bigger.')
  assert.equal((await until('done')).open, undefined)
  // One that is new each time does not fill all that the agent is told.
  for (let n = 0; n < 100; n++) await desk.act({ do: 'loaded', load: 1, errors: [`no way for enemy ${n}`] })
  await say('Bigger.')
  while (heard.length < 2) await new Promise(done => setTimeout(done, 2))
  assert.equal(heard[1].match(/no way for enemy/g).length, 12)
})

test('what the game says without any change is not laid to the change, but still told', async t => {
  const play = [{ keys: ['Space'], seconds: 1 }]
  const { heard, seen, say, until } = setup(
    t,
    [
      () => ({ ...done('Let me see how it is now.'), play }),
      change('let size = 2\n', { ...done('Mended.'), play }),
      () => done('Mended.'),
    ],
    load => ({
      errors: ['jump is not defined'],
      off: 0,
      picture: picture(`after ${load}`),
      tried: [tried(['Space'], 0)],
    }),
  )
  await say('It crashes when I jump.', { pack })
  assert.deepEqual((await until('done')).open, ['jump is not defined'])
  for (const text of heard.slice(1)) assert.match(text, /did so before you changed anything.*\njump is not/)
  assert.deepEqual(seen[2], ['before', 'after 2', 'with Space'])
})

test('nor in a wish that goes on, after a look before its next change', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const { heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => done('Bigger.'),
      () => ({ ...done('Let me see.'), views }),
      change('let size = 3\n', done('Bigger still.')),
      () => done('Bigger still.'),
    ],
    load => ({ errors: load > 1 ? ['jump is not defined'] : [], off: 0, picture: picture('now') }),
  )
  await say('Bigger.', { pack })
  await until('done')
  await say('A bit more.', { on: true, pack })
  await until('done')
  assert.match(heard[3], /did so before you changed anything.*\njump is not/)
  assert.doesNotMatch(heard[4], /went wrong after your change/)
})

test('a crash that a wish has left is its own, also after a look at it', async t => {
  const crash = 'player.jump is not a function'
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const { heard, say, until, read } = setup(
    t,
    [
      change('let size = 2 // crashes\n', done('You can jump.')),
      () => done('You can jump. That is none of mine.'),
      () => ({ ...done('Let me see.'), views }),
      change('let size = 3 // crashes\n', done('Mended.')),
      change('let size = 4\n', done('Really mended.')),
      () => done('Really mended.'),
    ],
    () => ({ errors: read().includes('crashes') ? [crash] : [], off: 0, picture: picture('now') }),
  )
  await say('Let me jump.', { pack })
  assert.deepEqual((await until('done')).open, [crash])
  await say('It crashes. Mend that.', { on: true, pack })
  assert.equal((await until('done')).open, undefined)
  assert.match(heard[4], /went wrong after your change:\nplayer\.jump/)
})

test('what went wrong before its first change is not a wish’s own when that goes on', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const look = () => ({ ...done('Let me see.'), views })
  const { desk, heard, say, until, read } = setup(
    t,
    [
      ...[look, change('let size = 2\n', done('Bigger.')), () => done('Bigger.')],
      ...[change('let size = 3\n', done('Bigger still.')), () => done('Bigger still.')],
      ...[look, change('let size = 4\n', done('Even bigger.')), () => done('Even bigger.')],
    ],
    () => ({ errors: ['no bark.png'], off: 0, picture: picture('now') }),
  )
  await say('Bigger.', { pack })
  await until('done')
  for (const more of ['A bit more.', 'Once more.']) {
    await say(more, { on: true, pack })
    await until('done')
  }
  assert.equal(heard.length, 8)
  for (const text of heard) assert.doesNotMatch(text, /went wrong after your change/)
  // It was finished each time, and is one wish.
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let size = 1\n')
})

test('a new error is seen among many old ones', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const wrong = [1, 2, 3, 4, 5, 6].map(n => `no bark${'!'.repeat(n)}`)
  const { desk, say, until, read } = setup(
    t,
    [
      () => ({ ...done('Let me see.'), views }),
      change('let size = 2\n', done('Bigger.')),
      () => done('Bigger.'),
      ...Array.from({ length: 9 }, () => change('let size = 3\n', done('I can’t mend it.'))),
    ],
    load => ({
      errors: load > 2 ? [...wrong, 'jump is not defined'] : wrong,
      off: 0,
      picture: picture('now'),
    }),
  )
  await say('Bigger.', { pack })
  await until('done')
  await say('A bit more.', { on: true, pack })
  await until('done')
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let size = 2\n', 'only the round that has broken something is taken back')
})

test('more old errors than can be told are all old', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const wrong = [1, 2, 3, 4, 5, 6, 7, 8].map(n => `no bark${'!'.repeat(n)}`)
  const { heard, say, until } = setup(
    t,
    [
      () => ({ ...done('Let me see.'), views }),
      change('let size = 2\n', done('Bigger.')),
      ...Array.from({ length: 9 }, () => () => done('Bigger.')),
    ],
    () => ({ errors: wrong, off: 0, picture: picture('now') }),
  )
  await say('Bigger.', { pack })
  await until('done')
  assert.equal(heard.length, 3)
  for (const text of heard) assert.doesNotMatch(text, /went wrong after your change/)
})

/** A type check that takes each line BAD for an error. */
function typed(root) {
  const bin = join(root, 'node_modules/typescript/bin')
  mkdirSync(bin, { recursive: true })
  const tsc = `
    require('node:fs').readFileSync('game.js', 'utf8').split('\\n').forEach((line, i) => {
      if (line.startsWith('BAD')) console.log('game.js(' + (i + 1) + ',1): error TS2: ' + line)
    })`
  writeFileSync(join(bin, 'tsc'), tsc)
  writeFileSync(join(root, 'tsconfig.json'), '{}')
}
const blamed = /went wrong after your change/

test('what was always wrong is still known when the editor is started again in the middle of a wish', async t => {
  const game = () => ({ errors: ['no music.mp3'], off: 0 })
  const first = setup(
    t,
    [change('BAD_old\nlet size = 2\n', { outcome: 'ask', say: 'How big?', wants: 'text' })],
    game,
  )
  typed(first.root)
  first.write('BAD_old\nlet size = 1\n')
  await first.desk.act({ do: 'loaded', load: 0, errors: ['no music.mp3'] })
  await first.say('Bigger.')
  await first.until('asking')
  await first.desk.close()
  const { desk, heard, say, until } = setup(
    t,
    [
      change('BAD_old\nBAD_new\nlet size = 3\n', done('Three.')),
      change('BAD_old\nlet size = 3\n', done('Three.')),
    ],
    game,
    first,
  )
  await desk.act({ do: 'loaded', load: 0, errors: ['no music.mp3'] })
  await say('Three.', { to: 1 })
  assert.equal((await until('done')).open, undefined)
  assert.match(heard[1], blamed)
  assert.match(heard[1], /BAD_new/)
  assert.doesNotMatch(heard[1], /BAD_old|change:\n.*music/)
})

test('an old error that was away for a while is still an old one', async t => {
  let wrong = ['no boom.mp3']
  const all = (more = {}) =>
    setup(
      t,
      [
        change('let size = 2\n', done('Two.')),
        change('let size = 3\n', done('Three.')),
        change('let size = 4\n', done('Four.')),
      ],
      () => ({ errors: wrong, off: 0, ...more }),
    )
  // A wish takes away what goes wrong, and is taken back.
  const one = all()
  await one.desk.act({ do: 'loaded', load: 0, errors: wrong })
  wrong = []
  await one.say('No explosions.')
  await one.until('done')
  wrong = ['no boom.mp3']
  await one.desk.act({ do: 'undo', id: 1 })
  await new Promise(done => setTimeout(done, 20))
  await one.say('Bigger.')
  assert.equal((await one.until('done')).open, undefined)
  // Or it comes in minute two, and the game was started again and played for one.
  const two = all()
  await two.desk.act({ do: 'loaded', load: 0, errors: wrong })
  await two.say('Bigger.')
  await two.until('done')
  await two.desk.act({ do: 'tape' })
  two.desk.forPage()
  wrong = []
  await two.desk.act({ do: 'loaded', load: 1, errors: [] })
  await two.say('Bigger still.')
  await two.until('done')
  wrong = ['no boom.mp3']
  await two.desk.act({ do: 'loaded', load: 2, errors: wrong })
  await two.say('More.')
  assert.equal((await two.until('done')).open, undefined)
})

test('what goes wrong after a question that has changed nothing is the game’s own', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  let wrong = []
  const { desk, heard, say, until } = setup(
    t,
    [
      () => ({ ...done('Let me see.'), views }),
      () => done('A barn.'),
      change('let size = 2\n', done('Red.')),
    ],
    () => ({ errors: wrong, off: 0, picture: picture('now') }),
  )
  await say('What is that?', { pack })
  await until('done')
  wrong = ['no boom.mp3']
  await desk.act({ do: 'loaded', load: desk.state.load, errors: wrong })
  await say('A red sky.')
  assert.equal((await until('done')).open, undefined)
  for (const text of heard) assert.doesNotMatch(text, blamed)
})

test('a type error that a wish has left stays its own when a round of it is taken back', async t => {
  const { desk, root, heard, say, until } = setup(t, [
    ...[change('BAD\n', done('Done.')), () => done('I can’t mend it.')],
    ...[change('BAD\nlet more\n', done('More.')), () => done('Still not.')],
    ...[change('BAD\nlet less\n', done('Less.')), () => done('Still not.')],
  ])
  typed(root)
  await say('One.')
  await until('done')
  await say('Two.', { on: true })
  await until('done')
  await desk.act({ do: 'undo', id: 1 })
  await say('Three.', { on: true })
  assert.deepEqual((await until('done')).open, ['game.js(1,1): error TS2: BAD'])
  assert.match(heard.at(-1), blamed)
})

test('the agent hears of what the creator has changed by hand, also if they take something back first', async t => {
  const { desk, heard, root, say, until } = setup(t, [
    change('let size = 2\n', done('Two.')),
    change('let size = 3\n', done('Three.')),
  ])
  await say('Bigger.')
  await until('done')
  writeFileSync(join(root, 'rules.js'), 'let lives = 5\n')
  await desk.act({ do: 'undo', id: 1 })
  await say('Fewer lives.')
  await until('done')
  assert.match(heard[1], /changed files themselves: rules\.js/)
})

test('the limit of a day that changed nothing says nothing about the game', async t => {
  const first = setup(t, [
    () => {
      throw Error('You have hit your limit.')
    },
  ])
  await first.say('Bigger.')
  await first.until('failed')
  await first.desk.close()
  const { desk, say, until } = setup(
    t,
    [change('let size = 2\n', done('Bigger.'))],
    () => ({ errors: ['no sound'] }),
    first,
  )
  await desk.act({ do: 'loaded', load: 0, errors: ['no sound'] })
  await say('Bigger.')
  assert.equal((await until('done')).open, undefined)
})

test('going on with what is broken still has a way back to what was not', async t => {
  let wrong = false
  const { desk, say, until, read } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      ...[3, 4, 5, 6, 7, 8, 9].map(n => change(`let size = ${n}\n`, done('I can’t mend it.'))),
      change('let size = 10\n', { outcome: 'ask', say: 'Which?' }),
    ],
    () => ({ errors: wrong ? ['jump is not defined'] : [] }),
  )
  await say('Bigger.')
  await until('done')
  wrong = true
  await say('Bigger still.', { on: true })
  assert.deepEqual((await until('done')).open, ['jump is not defined'])
  await say('Mend it.', { on: true })
  await until('asking')
  await desk.act({ do: 'stop' })
  assert.equal(read(), 'let size = 9\n', 'a stopped round costs no other')
  for (const size of [2, 1]) {
    await desk.act({ do: 'undo', id: 1 })
    assert.equal(read(), `let size = ${size}\n`)
  }
})

test('a round that has changed nothing leaves no step back, and no trace of an error that is not its own', async t => {
  const { desk, heard, say, until, read, turned } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => undefined,
      () => {
        throw Error('You have hit your limit.')
      },
      change('let size = 3\n', done('Bigger still.')),
      () => done('Bigger still.'),
    ],
    load => ({ errors: load > 1 ? ['jump is not defined'] : [] }),
  )
  await say('Bigger.')
  await until('done')
  await say('Which key opens the door?', { on: true })
  await turned(2)
  await desk.act({ do: 'loaded', load: 1, errors: ['jump is not defined'] })
  desk.answer(done('The E key.'))
  const wish = await until('done')
  assert.deepEqual([wish.said.at(-1).text, wish.finished, heard.length], ['The E key.', undefined, 2])
  await say('And red.', { on: true })
  await turned(3)
  await until('done')
  assert.equal(wish.said.at(-1).text, 'You have hit your limit.')
  assert.deepEqual([desk.state.load, wish.finished], [1, undefined])
  await say('Bigger still.', { on: true })
  await until('done')
  assert.match(heard[3], /The game said this as the creator played on: jump is not defined/)
  // Something is wrong since then, so they can step back to what was fine first.
  for (const size of [2, 1]) {
    await desk.act({ do: 'undo', id: 1 })
    assert.equal(read(), `let size = ${size}\n`)
  }
})

test('a round that breaks off and goes on takes nothing of the others with it', async t => {
  const { desk, say, until, turned, read } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => {
        throw Error('You have hit your limit.')
      },
      change('let size = 3\n', undefined),
      change('let size = 4\n', done('Bigger still.')),
    ],
    () => ({ errors: [] }),
  )
  await say('Bigger.')
  await until('done')
  await say('Still bigger.', { on: true })
  await turned(2)
  await say('Go on.', { on: true })
  await turned(3)
  await desk.act({ do: 'stop' })
  assert.equal(read(), 'let size = 2\n')
  // Nor does one that did not fit on the disk.
  const { keep } = desk.history
  desk.history.keep = () => {
    throw Error('ENOSPC: no space left on device')
  }
  await say('Still bigger.', { on: true })
  await until('failed')
  desk.history.keep = keep
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let size = 2\n')
})

test('an error of the game from before is told as such, whoever it belongs to', async t => {
  const { desk, heard, say, until } = setup(
    t,
    [change('let size = 2\n', done('Mended.')), () => done('It still fails.')],
    () => ({ errors: ['no tree.png'], picture: picture('now') }),
  )
  await desk.act({ do: 'loaded', load: 0, errors: ['no tree.png'] })
  await say('The tree is white, mend it.', { pack })
  assert.equal((await until('done')).open, undefined, 'it is not laid to the agent')
  assert.match(
    heard[1],
    /did so before you changed anything for their last words:\nno tree\.png\nThe game runs/,
  )
})

test('an error that a change has brought is never told as an old one', async t => {
  const errors = [...Array(12).fill('no model yet'), 'no mill.glb']
  const { heard, say, until } = setup(
    t,
    [change('let mill\n', done('A mill.')), change('let size = 2\n', done('Mended.')), () => done('A mill.')],
    load => ({ errors: load > 1 ? [] : errors, off: 0, missed: 0, picture: picture('now') }),
  )
  await say('A mill here.', { pack })
  await until('done')
  assert.match(heard[1], /went wrong after your change:\nno model yet\nno mill\.glb\n/)
  assert.doesNotMatch(heard[1], /did so before/)
})

test('looking before a change in a wish that goes on is no look at a change', async t => {
  const views = [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }]
  const { heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', done('Bigger.')),
      () => done('Bigger.'),
      () => ({ ...done('A look.'), views }),
      () => done('It is red.'),
    ],
    () => ({ errors: [], off: 0, missed: 0, picture: picture('now') }),
  )
  await say('Bigger.', { pack })
  await until('done')
  await say('Which colour has it?', { on: true, pack })
  await until('done')
  assert.match(
    heard[3],
    /as you have changed nothing yet for their last words.*If they only asked, change nothing/s,
  )
})

test('a game that has only started is not said to be where the creator was', async t => {
  // A page without a tape says nothing about the way back.
  const { heard, say, until } = setup(
    t,
    [
      change('let size = 2\n', { ...done('Bigger.'), views: [{ n: 0, from: [0, 9, 0], point: [0, 0, 0] }] }),
      () => done('Bigger.'),
    ],
    () => ({ errors: [], picture: picture('now') }),
  )
  await say('Bigger.', { pack })
  await until('done')
  assert.match(heard[1], /did not get to the moment where the creator was: it has only started/)
})

test('each step back names the words that it takes back', async t => {
  const { desk, heard, say, until, read } = setup(
    t,
    [
      ...['one', 'two', 'three'].flatMap(n => [change(`let ${n}\n`, done(n)), () => done(n)]),
      () => done('Yes.'),
    ],
    () => ({ errors: ['no sound'], off: 0, missed: 0, picture: picture('now') }),
  )
  await say('One.', { pack })
  await until('done')
  for (const text of ['Two.', 'Three.']) {
    await say(text, { on: true, pack })
    await until('done')
  }
  await desk.act({ do: 'undo', id: 1 })
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let one\n')
  await say('Is it one?')
  await until('done')
  assert.match(heard.at(-1), /taken back.*"Three\.".*taken back.*"Two\."/s)
})

test('a step that breaks off is said, and what there is of it is in the game', async t => {
  const { desk, say, until, read } = setup(t, [
    change('let size = 2\n', { outcome: 'ask', say: 'Which red?' }),
  ])
  await say('Red.')
  await until('asking')
  const { undo, redo } = desk.history
  const full = () => {
    throw Error('no space left')
  }
  desk.history.undo = full
  await desk.act({ do: 'stop' })
  const wish = await until('stopped')
  assert.deepEqual([wish.open, wish.undone], [['Not all of it could be taken back: no space left'], false])
  assert.equal(desk.state.load, 1, 'the question had not been tried')
  desk.history.undo = undo
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(read(), 'let size = 1\n')
  desk.history.redo = full
  await assert.rejects(desk.act({ do: 'redo', id: 1 }), /no space left/)
  assert.deepEqual([desk.state.load, wish.undone], [3, true], 'nothing of it was brought back')
  desk.history.undo = full
  await assert.rejects(desk.act({ do: 'redo', id: 1 }), /no space left/)
  assert.equal(wish.undone, false, 'part of it may be there')
  desk.history.undo = undo
  desk.history.redo = redo
  await desk.act({ do: 'undo', id: 1 })
  assert.equal(wish.undone, true)
})

test('an old error that was mended and comes again is not an old one any more', async t => {
  const { desk, say, until } = setup(
    t,
    [
      change('let size = 2\n', done('Mended.')),
      ...[3, 4, 5, 6, 7, 8, 9].map(n => change(`let size = ${n}\n`, done('I can’t mend it.'))),
    ],
    load => ({ errors: load === 1 ? [] : ['no sound'], off: 0 }),
  )
  await desk.act({ do: 'loaded', load: 0, errors: ['no sound'] })
  await say('Mend the sound.')
  assert.equal((await until('done')).open, undefined)
  await say('Bigger.')
  assert.deepEqual((await until('done')).open, ['no sound'])
})

for (const [what, id] of [
  ['the change that mended it', 2],
  ['another one', 1],
])
  test(`what an old error counts for when ${what} is taken back`, async t => {
    const { desk, root, say, until } = setup(
      t,
      [
        () => {
          writeFileSync(join(root, 'other.js'), '2')
          return done('Bigger.')
        },
        change('let size = 2\n', done('Mended.')),
        ...Array.from({ length: 9 }, (_, n) => change(`let size = ${n + 3}\n`, done('I can’t mend it.'))),
      ],
      load => ({ errors: load === 2 || (load === 3 && id === 1) ? [] : ['no sound'], off: 0 }),
    )
    await desk.act({ do: 'loaded', load: 0, errors: ['no sound'] })
    for (const text of ['Bigger.', 'Mend the sound.']) {
      await say(text)
      await until('done')
    }
    await desk.act({ do: 'undo', id })
    await new Promise(done => setTimeout(done, 20))
    await say('Another sound.')
    assert.deepEqual((await until('done')).open, id === 1 ? ['no sound'] : undefined)
  })

test('a game that loads itself again on every tape does not get at what the player has saved', async t => {
  const { desk } = setup(t, [])
  const store = [{ level: '7' }, {}]
  await desk.act({ do: 'tape', tape: { store, steps: [] } })
  const pages = [1, 2, 3, 4].map(() => desk.forPage())
  assert.deepEqual(
    pages.map(p => [!!p.tape, p.store]),
    [...Array(3).fill([true, undefined]), [false, store]],
  )
  await desk.act({ do: 'loaded', load: 0, errors: [], missed: 0 })
  assert.equal(desk.forPage().store, undefined, 'played on from there, it is the player’s own again')
})
