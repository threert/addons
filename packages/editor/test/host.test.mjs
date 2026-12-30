import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer, get } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { Codex, answerOf } from '../src/host/agent.ts'
import { instructions, mark, told } from '../src/host/brief.ts'
import { added, types, unreadable } from '../src/host/check.ts'
import { commandOf, inject, serveGame } from '../src/host/game.ts'
import { Conflict, History } from '../src/host/history.ts'
import { servePage } from '../src/host/serve.ts'
import { readSetup, usual } from '../src/host/setup.ts'

/** A folder with these files, gone after the test. */
function folder(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'editor-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  for (const [path, text] of Object.entries(files)) put(path, text)
  return { root, put, read: path => readFileSync(join(root, path), 'utf8') }
}

test('a wish is taken back and brought back as one, with new and removed files', t => {
  const game = folder(t, { 'src/a.js': 'one\n', 'src/gone.js': 'old\n', 'node_modules/x/i.js': 'x' })
  const history = new History(game.root, folder(t).root)
  game.put('src/a.js', 'one\ntwo\n')
  game.put('models/lamp.glb', 'model')
  rmSync(join(game.root, 'src/gone.js'))
  game.put('node_modules/x/i.js', 'y')
  assert.deepEqual(history.keep(1).changes, [
    { path: 'models/lamp.glb', kind: 'new' },
    { path: 'src/a.js', kind: 'changed' },
    { path: 'src/gone.js', kind: 'gone' },
  ])
  assert.deepEqual(history.look(), [])
  history.undo(1)
  assert.equal(game.read('src/a.js'), 'one\n')
  assert.equal(game.read('src/gone.js'), 'old\n')
  assert.ok(!existsSync(join(game.root, 'models/lamp.glb')))
  history.redo(1)
  assert.equal(game.read('src/a.js'), 'one\ntwo\n')
  assert.equal(game.read('models/lamp.glb'), 'model')
  assert.deepEqual(
    readdirSync(join(game.root, 'src')),
    ['a.js'],
    'nothing of the editor stays in the project',
  )
})

test('later work is never written over', t => {
  const game = folder(t, { 'a.js': '1', 'b.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  game.put('b.js', '2')
  history.keep(1)
  game.put('b.js', 'the creator’s own')
  assert.throws(
    () => history.undo(1),
    e => e instanceof Conflict && e.paths.join() === 'b.js',
  )
  assert.equal(game.read('a.js'), '2', 'all of it or nothing')
})

test('what comes and goes between two rounds of a wish is no part of it', t => {
  const game = folder(t, { 'a.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('notes.txt', 'on the way')
  assert.equal(history.keep(1).more, true)
  rmSync(join(game.root, 'notes.txt'))
  game.put('a.js', '2')
  assert.deepEqual(history.keep(1).changes, [{ path: 'a.js', kind: 'changed' }])
  assert.equal(history.keep(1).more, false)
  game.put('notes.txt', 'the creator’s own')
  history.undo(1)
  assert.deepEqual([game.read('a.js'), game.read('notes.txt')], ['1', 'the creator’s own'])
})

test('an editor that ended while the agent worked still knows what it had changed', t => {
  const game = folder(t, { 'a.js': '1', 'b.js': '1' })
  const home = folder(t).root
  new History(game.root, home)
  game.put('a.js', '2')
  game.put('new.js', '1')
  const history = new History(game.root, home, true)
  assert.deepEqual(history.keep(1).changes, [
    { path: 'a.js', kind: 'changed' },
    { path: 'new.js', kind: 'new' },
  ])
  history.undo(1)
  assert.deepEqual(readdirSync(game.root).sort(), ['a.js', 'b.js'])
  assert.equal(game.read('a.js'), '1')
})

test('two wishes that follow each other are taken back one by one', t => {
  const game = folder(t, { 'a.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  history.keep(1)
  game.put('a.js', '3')
  history.keep(2)
  assert.throws(() => history.undo(1), Conflict)
  history.undo(2)
  history.undo(1)
  assert.equal(game.read('a.js'), '1')
})

test('only what a package makes of itself is left out', t => {
  const game = folder(t, {
    'package.json': '{}',
    'src/build/wall.js': '1',
    'dist/game.js': '1',
    'dev.log': '1',
  })
  const history = new History(game.root, folder(t).root)
  for (const path of ['src/build/wall.js', 'dist/game.js', 'dev.log']) game.put(path, '2')
  assert.deepEqual(history.keep(1).changes, [{ path: 'src/build/wall.js', kind: 'changed' }])
})

test('what the project makes anew all the time does not stand in the way of undo', t => {
  const game = folder(t, { 'a.js': '1', 'made/list.js': '1', '.gitignore': 'made/' })
  const git = (...args) => execFileSync('git', args, { cwd: game.root, stdio: 'ignore' })
  git('init')
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  game.put('made/list.js', '2')
  history.keep(1)
  game.put('made/list.js', '3')
  assert.deepEqual(history.undo(1), { moved: 1, left: ['made/list.js'] })
  assert.deepEqual([game.read('a.js'), game.read('made/list.js')], ['1', '3'])
})

test('the same change once more, after the creator had taken it back by hand, is the wish’s again', t => {
  const game = folder(t, { 'a.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  history.keep(1)
  history.mark(1)
  game.put('a.js', '1')
  history.look()
  game.put('a.js', '2')
  history.keep(1)
  assert.equal(history.back(1).moved, 1)
  assert.equal(game.read('a.js'), '1')
})

test('a change comes back only onto what it was made from', t => {
  const game = folder(t, { 'a.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  history.keep(1)
  game.put('a.js', '1')
  history.keep(2)
  history.undo(2)
  history.undo(1)
  // It is what the second wish has made of it, but only as the first one is not there.
  assert.throws(() => history.redo(2), Conflict)
  history.redo(1)
  history.redo(2)
  assert.equal(game.read('a.js'), '1')
})

test('a folder that was gone when the editor started again is part of the change', t => {
  const game = folder(t, { 'a.js': '1', 'old/deep/b.js': '1' })
  const home = folder(t).root
  new History(game.root, home)
  rmSync(join(game.root, 'old'), { recursive: true })
  const history = new History(game.root, home, true)
  assert.deepEqual(history.keep(1, Date.now() + 1000).changes, [{ path: 'old/deep/b.js', kind: 'gone' }])
  history.undo(1)
  assert.equal(game.read('old/deep/b.js'), '1')
  rmSync(join(game.root, 'old'), { recursive: true })
  const later = new History(game.root, home, true)
  assert.deepEqual(later.keep(2, Date.now() - 60_000).changes, [], 'days later it was somebody else')
})

test('a locked file does not lock the editor out', { skip: process.platform !== 'darwin' }, t => {
  const game = folder(t, { 'a.js': '1', 'model.glb': 'one' })
  const lock = how => execFileSync('chflags', [how, join(game.root, 'model.glb')])
  const home = folder(t).root
  lock('uchg')
  let history
  try {
    new History(game.root, home)
    history = new History(game.root, home)
  } finally {
    lock('nouchg')
  }
  game.put('model.glb', 'two')
  lock('uchg')
  try {
    history.keep(1)
  } finally {
    lock('nouchg')
  }
  history.undo(1)
  assert.equal(game.read('model.glb'), 'one')
})

test('a repository around the project that leaves it out says nothing about its files', t => {
  const { root, put, read } = folder(t, { '.gitignore': 'game/', 'game/a.js': '1' })
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
  const history = new History(join(root, 'game'), folder(t).root)
  put('game/a.js', '2')
  history.keep(1)
  put('game/a.js', 'the creator’s own')
  assert.throws(() => history.undo(1), Conflict)
  assert.equal(read('game/a.js'), 'the creator’s own')
})

test('a folder in the place of a file, and a file that is gone already, do not stand in the way of undo', t => {
  const game = folder(t, { 'car.js': '1' })
  const history = new History(game.root, folder(t).root)
  rmSync(join(game.root, 'car.js'))
  game.put('car.js/wheel.js', '1')
  game.put('car.js/parts/door.js', '1')
  game.put('horn.js', '1')
  history.keep(1)
  rmSync(join(game.root, 'horn.js'))
  history.undo(1)
  assert.deepEqual([readdirSync(game.root), game.read('car.js')], [['car.js'], '1'])
})

test('an undo that would have to write over what git ignores does not begin', t => {
  const game = folder(t, { car: '1', '.gitignore': 'status.json' })
  execFileSync('git', ['init'], { cwd: game.root, stdio: 'ignore' })
  const history = new History(game.root, folder(t).root)
  rmSync(join(game.root, 'car'))
  game.put('car/status.json', '1')
  history.keep(1)
  game.put('car/status.json', '2')
  assert.throws(() => history.undo(1), Conflict)
  assert.equal(game.read('car/status.json'), '2')
})

test('a step that breaks off in the middle can be taken back and done again', {
  skip: process.platform === 'win32',
}, t => {
  const game = folder(t, { 'a.js': '1', 'src/b.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  game.put('src/b.js', '2')
  history.keep(1)
  history.undo(1)
  chmodSync(join(game.root, 'src'), 0o555)
  assert.throws(() => history.redo(1), /EACCES|EPERM|ENOENT/)
  chmodSync(join(game.root, 'src'), 0o755)
  history.undo(1)
  assert.deepEqual([game.read('a.js'), game.read('src/b.js')], ['1', '1'])
  assert.deepEqual(readdirSync(join(game.root, 'src')), ['b.js'])
  history.redo(1)
  assert.deepEqual([game.read('a.js'), game.read('src/b.js')], ['2', '2'])
})

test('a file where a folder has to be again stops an undo before it begins', t => {
  const game = folder(t, { 'a.js': '1', 'car/wheel.js': '1' })
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  rmSync(join(game.root, 'car'), { recursive: true })
  history.keep(1)
  game.put('car', 'the creator’s own')
  assert.throws(() => history.undo(1), Conflict)
  assert.deepEqual([game.read('a.js'), game.read('car')], ['2', 'the creator’s own'])
})

test('a file that is taken back is a new one for a server that goes by its time', t => {
  const game = folder(t, { 'a.js': '1' })
  const old = new Date(Date.now() - 3600e3)
  utimesSync(join(game.root, 'a.js'), old, old)
  const history = new History(game.root, folder(t).root)
  game.put('a.js', '2')
  history.keep(1)
  history.undo(1)
  assert.ok(Date.now() - statSync(join(game.root, 'a.js')).mtimeMs < 60e3)
})

test('a name that is only written differently now is still the same work', t => {
  const game = folder(t, { 'src/Player.js': '1' })
  const history = new History(game.root, folder(t).root)
  renameSync(join(game.root, 'src/Player.js'), join(game.root, 'src/player.js'))
  history.look()
  game.put('src/player.js', '2')
  history.keep(1)
  history.undo(1)
  assert.equal(game.read('src/player.js'), '1')
  rmSync(join(game.root, 'src/player.js'))
  game.put('src/PLAYER.js', '3')
  history.keep(2)
  history.undo(2)
  assert.deepEqual([readdirSync(join(game.root, 'src')), game.read('src/player.js')], [['player.js'], '1'])
})

test('others may write into the project all the while', async t => {
  const game = folder(t, { 'a.js': '1' })
  const history = new History(game.root, folder(t).root)
  const busy = spawn(
    process.execPath,
    [
      '-e',
      `const fs = require('node:fs'); console.log('here')
      for (;;) { fs.writeFileSync('scores.json.tmp', String(Math.random())); fs.renameSync('scores.json.tmp', 'scores.json') }`,
    ],
    { cwd: game.root },
  )
  try {
    await once(busy.stdout, 'data')
    for (const end = Date.now() + 400; Date.now() < end; ) history.look()
    game.put('a.js', '2')
    assert.ok(history.keep(1).changes.some(c => c.path === 'a.js'))
  } finally {
    const over = once(busy, 'exit')
    busy.kill()
    await over
  }
})

test('the script comes before the first one of the page', () => {
  const first = (html, before) => assert.ok(inject(html, 'X').startsWith(`${before}<script>X</script>`), html)
  first('<!doctype html><html><head><script src=a.js></script>', '<!doctype html><html><head>')
  first('<!DOCTYPE html>\n<html lang="de">\n<body>', '<!DOCTYPE html>\n<html lang="de">')
  first('<!doctype html><header>no head</header>', '<!doctype html>')
  first('<canvas>', '')
})

/** Asks as a browser does for a page. `fetch` would not send the header. */
const page = url =>
  new Promise((done, fail) =>
    get(url, { headers: { 'sec-fetch-dest': 'iframe', accept: 'text/html' } }, async r =>
      done([r.statusCode, (await r.toArray()).join('')]),
    ).on('error', fail),
  )
const text = async (url, headers) => {
  const r = await fetch(url, { headers })
  return [r.status, await r.text()]
}

test('a plain page is served with the script, and nothing outside its folder is', async t => {
  const all = folder(t, {
    'secret.txt': 'no',
    'game/index.html': '<head></head>',
    'game/a b.js': '1\n2',
    'game/shut.js': 'nobody may read it',
    'game/.env': 'KEY',
  })
  const root = join(all.root, 'game')
  symlinkSync(join(all.root, 'secret.txt'), join(root, 'link.txt'))
  const game = await serveGame({
    root,
    page: 'index.html',
    port: 0,
    script: () => 'X',
    editor: () => 'http://127.0.0.1:7',
  })
  t.after(() => game.close())
  const ask = (path, headers) => text(new URL(path, game.url), headers)
  chmodSync(join(root, 'shut.js'), 0)
  await ask('/shut.js').catch(() => {})
  assert.deepEqual(await page(game.url), [200, '<head><script>X</script></head>'], 'it goes on after that')
  assert.deepEqual(await ask('/'), [200, '<head></head>'], 'only a page in a frame gets it')
  assert.deepEqual(await ask('/', { 'sec-fetch-dest': 'document' }), [200, '<head></head>'])
  const raw = headers => new Promise(done => get(game.url, { headers }, answer => done(answer.resume())))
  const framed = await raw({ 'sec-fetch-dest': 'iframe' })
  assert.equal(framed.headers['content-security-policy'], 'frame-ancestors http://127.0.0.1:7')
  for (const host of ['127.0.0.1:80.example.com', 'localhost:80'])
    assert.equal((await raw({ host })).statusCode, 403)
  assert.deepEqual(await ask('/a%20b.js'), [200, '1\n2'])
  assert.deepEqual(await ask('/a%20b.js', { range: 'bytes=2-' }), [206, '2'])
  assert.equal((await ask('/%2e%2e/secret.txt'))[0], 404)
  assert.equal((await ask('/..%2fsecret.txt'))[0], 404)
  assert.equal((await ask('/.env'))[0], 404)
  assert.equal((await ask('/link.txt'))[0], 404)
  assert.equal((await ask('/%'))[0], 400)
  assert.deepEqual(await ask('/a%20b.js', { 'service-worker': 'script' }), [200, 'self.skipWaiting()'])
  assert.equal(await game.source(`${game.url}a%20b.js:2:1`), 'a b.js:2')
  assert.equal(await game.source('http://127.0.0.1:9/a.js:2:1'), undefined)
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<head></head>')
})

test('a project is served by its own command, wherever its page is', async t => {
  const map = {
    version: 3,
    sources: ['world.ts'],
    sourcesContent: ['let a: number\nlet b: number\n'],
    names: [],
    mappings: 'AACA',
  }
  const served = `let b\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
  const { root } = folder(t, {
    'package.json': '{"scripts":{"dev":"node tools/prepare.js && node tools/serve.js","start":"no"}}',
    'tools/prepare.js': "require('node:fs').writeFileSync('ready', '')",
    'tools/serve.js': `
      require('node:fs').readFileSync('ready')
      const server = require('node:http').createServer((q, r) => {
        if (q.url === '/old') return r.writeHead(302, { location: 'http://' + q.headers.host + '/walk/', 'content-type': 'text/html' }).end('<p>')
        if (q.url === '/from') return r.end(String(q.headers.origin))
        const page = q.url === '/walk/'
        r.writeHead(200, { 'content-type': page ? 'text/html' : 'text/javascript', 'x-host': q.headers.host })
        r.end(page ? '<head></head>' : ${JSON.stringify(served)})
      })
      server.on('upgrade', (q, s) => s.end('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n' + q.headers.origin))
      const scores = require('node:http').createServer((q, r) => r.writeHead(200, { 'content-type': 'application/json' }).end('[]'))
      // Its other server is up first. Some also end when nobody can write to them.
      process.stdin.on('end', () => process.exit()).resume()
      scores.listen(0, '127.0.0.1', () => {
        console.log('Scores at http://localhost:' + scores.address().port + '.')
        server.listen(0, '127.0.0.1', () => console.log('\\x1b[32mLocal\\x1b[0m: http://localhost:' + server.address().port + '/walk/'))
      })`,
    'other/world.ts': 'let a: string\nlet b: string\n',
    'walk/world.ts': 'let a: number\nlet b: number\n',
  })
  const said = []
  const game = await serveGame({ root, port: 0, script: () => 'X', editor: () => '', log: l => said.push(l) })
  const talk = origin =>
    new Promise((done, fail) =>
      get(new URL('/', game.url), { headers: { connection: 'Upgrade', upgrade: 'websocket', origin } })
        .on('upgrade', async (_, socket, head) => done(String(head) + (await socket.toArray()).join('')))
        .on('error', fail),
    )
  try {
    assert.match(game.url, /:\d+\/walk\/$/)
    assert.deepEqual(await page(game.url), [200, '<head><script>X</script></head>'])
    assert.equal((await text(game.url))[1], '<head></head>')
    const moved = await fetch(new URL('/old', game.url), { redirect: 'manual' })
    assert.equal(moved.headers.get('location'), '/walk/', 'the page stays with the relay')
    assert.deepEqual(
      await page(new URL('/old', game.url)),
      [302, '<p>'],
      'the script waits for the real page',
    )
    const kept = (await fetch(new URL('/world.ts', game.url))).headers.get('cache-control')
    assert.equal(kept, 'no-cache', 'the browser asks again whether a script is still the same')
    const from = async origin => (await text(new URL('/from', game.url), { origin }))[1]
    assert.equal(await from('https://example.com'), 'https://example.com')
    assert.match(await from(new URL(game.url).origin), /^http:\/\/localhost:\d+$/)
    assert.equal(
      await game.source(new URL('/world.ts:1:1', game.url).href),
      'walk/world.ts:2',
      'by its text, not by its name',
    )
    await assert.rejects(talk('http://x'), 'a page from elsewhere does not talk to the dev server')
    assert.match(
      await talk(new URL(game.url).origin),
      /^http:\/\/localhost:\d+$/,
      'the dev server hears its own page',
    )
    assert.ok(said.some(l => l.startsWith('Local: ')))
  } finally {
    await game.close()
  }
})

test('a game whose own server starts anew on a change is there again', async t => {
  const { root } = folder(t, {
    'package.json': '{"scripts":{"dev":"node serve.js"}}',
    'serve.js': `
      const up = port => {
        const server = require('node:http').createServer((q, r) => {
          r.writeHead(200, { 'content-type': 'text/html', connection: 'close' }).end('<head></head>')
          if (q.url === '/change') r.on('finish', () => server.close(() => setTimeout(up, 600, server.port)))
        })
        server.listen(port, '127.0.0.1', () => {
          server.port = server.address().port
          if (!port) console.log('http://127.0.0.1:' + server.port)
        })
      }
      up(0)`,
  })
  const game = await serveGame({ root, port: 0, script: () => 'X', editor: () => '', log() {} })
  try {
    await text(new URL('/change', game.url))
    await new Promise(done => setTimeout(done, 100))
    assert.deepEqual(await page(game.url), [200, '<head><script>X</script></head>'])
  } finally {
    await game.close()
  }
})

test('the address of the game is the one that has a page, however the command says it', async t => {
  const { root } = folder(t, {
    'package.json': '{"scripts":{"dev":"node serve.js"}}',
    'serve.js': `
      const { createServer } = require('node:http')
      const serve = (type, status) => new Promise(done => {
        const server = createServer((q, r) => {
          // Some give a page only to those who ask for one.
          if (type === 'text/html' && !/html/.test(q.headers.accept)) return r.writeHead(404).end()
          if (q.url === '/long') return r.writeHead(200).write('1'), r.on('close', () => console.log('left'))
          r.writeHead(status(), { 'content-type': type })
          // It ends in the middle.
          if (q.url === '/half') return r.write('<p>'), setTimeout(() => r.destroy(), 20)
          r.end(type)
        })
        server.listen(0, '127.0.0.1', () => done('http://localhost:' + server.address().port))
      })
      const from = Date.now()
      Promise.all([serve('application/json', () => 200), serve('text/html', () => Date.now() - from > 400 ? 200 : 503)]).then(([scores, game]) => {
        process.stdout.write('Scores at <' + scores + '>, the game at [' + game.slice(0, 18))
        // The rest comes a while later, and no end of the line.
        setTimeout(() => process.stdout.write(game.slice(18) + '?level=1#/walk].'), 400)
      })`,
  })
  const said = []
  const game = await serveGame({ root, port: 0, script: () => 'X', editor: () => '', log: l => said.push(l) })
  try {
    assert.match(game.url, /\/\?level=1#\/walk$/)
    const headers = { accept: 'text/html' }
    assert.equal(await (await fetch(game.url, { headers })).text(), 'text/html')
    // A page that goes before it has everything. Nobody listens to that server any more.
    const stop = new AbortController()
    await fetch(new URL('/long', game.url), { headers, signal: stop.signal })
    stop.abort()
    const left = () => said.some(l => l.endsWith('left'))
    for (let i = 0; i < 200 && !left(); i++) await new Promise(done => setTimeout(done, 10))
    assert.ok(left(), said.join('\n'))
    await assert.rejects(page(new URL('/half', game.url)), 'nobody waits for the rest')
  } finally {
    await game.close()
  }
})

test('a server that names only its port is found, and none that somebody else has there', async t => {
  const pages = text => createServer((_, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(text))
  const other = pages('another')
  await new Promise(done => other.listen(0, '127.0.0.1', done))
  t.after(() => other.close())
  const taken = other.address().port
  const opened = async (...lines) => {
    const { root } = folder(t, {
      'package.json': '{"scripts":{"dev":"node serve.js"}}',
      'serve.js': `
        const serve = (text, up = () => true) => new Promise(done => {
          const server = require('node:http').createServer((q, r) => r.writeHead(up() ? 200 : 503, { 'content-type': 'text/html' }).end(text))
          server.listen(0, '127.0.0.1', () => done(server.address().port))
        })
        void (async () => { ${lines.join('\n')} })()`,
    })
    const game = await serveGame({ root, port: 0, script: () => '', editor: () => '' })
    try {
      return await (await fetch(game.url, { headers: { accept: 'text/html' } })).text()
    } finally {
      await game.close()
    }
  }
  const only = "console.log('Server listening on port ' + (await serve('the game')))"
  const [alone, beside, slow, moved] = await Promise.all([
    opened(`console.log('Something is already running on port ${taken}.')`, only),
    // A game for several players, whose server gives out what was built last week.
    opened(
      "console.log('Server running on port ' + (await serve('an old build')))",
      "setTimeout(async () => console.log('Local: http://localhost:' + (await serve('the game')) + '/'), 1500)",
    ),
    // The same with a server that needs a while for its first page.
    opened(
      "console.log('Server running on port ' + (await serve('an old build')))",
      'let up = false; setTimeout(() => (up = true), 4500)',
      "setTimeout(async () => console.log('Local: http://localhost:' + (await serve('the game', () => up)) + '/'), 500)",
    ),
    opened(
      `console.log('http://0.0.0.0:${taken} is already in use. Trying another port.')`,
      "console.log('Serving at http://127.0.0.1:' + (await serve('the game')))",
    ),
  ])
  assert.deepEqual([alone, beside, slow, moved], Array(4).fill('the game'))
})

test('the game’s own server ends with the editor, whatever ends that', { timeout: 20_000 }, async t => {
  const { root } = folder(t, {
    'package.json': '{"scripts":{"dev":"node serve.js"}}',
    // It names no address, so that the editor still waits for one.
    'serve.js': "console.log('ready ' + process.pid); setInterval(() => {}, 1000)",
  })
  const runs = pid => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  await Promise.all(
    ['SIGINT', 'SIGHUP'].map(async signal => {
      const cache = folder(t).root
      const editor = spawn(
        process.execPath,
        [join(import.meta.dirname, '../src/cli.ts'), root, '--no-open', '--port', '5871'],
        { env: { ...process.env, XDG_CACHE_HOME: cache } },
      )
      let said = ''
      for await (const d of editor.stdout) if (/ready \d+/.test((said += d))) break
      const [, pid] = /ready (\d+)/.exec(said)
      assert.ok(runs(Number(pid)))
      const ended = once(editor, 'exit')
      editor.kill(signal)
      await ended
      for (let i = 0; i < 100 && runs(Number(pid)); i++) await new Promise(done => setTimeout(done, 20))
      assert.ok(!runs(Number(pid)), signal)
    }),
  )
})

test('only the page that the terminal has named speaks for the creator, and only the last one', async t => {
  const heard = []
  const state = { project: 'game', game: 'http://127.0.0.1:9/', wishes: [], load: 0 }
  const served = await servePage(
    0,
    () => state,
    async action => void heard.push(action),
  )
  t.after(() => served.close())
  const post = headers =>
    fetch(new URL('/act', served.url), { method: 'POST', headers, body: '{"do":"stop"}' })
  assert.equal((await fetch(served.origin)).status, 403)
  assert.equal((await post({})).status, 403)
  const key = new URL(served.url).searchParams.get('key')
  assert.match(await (await fetch(served.url)).text(), /<body>/)
  assert.equal((await post({ 'x-key': key })).status, 200)
  assert.deepEqual(heard, [{ do: 'stop' }])
  const listen = async () => (await fetch(`${served.origin}/state?key=${key}`)).body
  const first = await listen()
  const second = await listen()
  assert.match(Buffer.concat(await Array.fromAsync(first)).toString(), /event: over/)
  served.show({ ...state, load: 7 })
  let text = ''
  for await (const d of second) if (/"load":7/.test((text += Buffer.from(d)))) break
  assert.doesNotMatch(text, /over/)
})

test('a command that does not get there says why', async t => {
  const { root, put } = folder(t, {
    'package.json': '{"scripts":{"dev":"node -e \\"console.error(9 + 1); process.exit(3)\\""}}',
  })
  await assert.rejects(
    serveGame({ root, port: 0, script: () => '', editor: () => '' }),
    /ended \(3\):[\s\S]*10/,
  )
  assert.throws(() => commandOf(root, 'walk'), /no script "walk"\. It has dev/)
  put('package.json', '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^7"}}')
  put('pnpm-lock.yaml', '')
  assert.throws(() => commandOf(root), /"pnpm install"/)
  assert.equal(commandOf(folder(t).root), undefined)
})

test('the packages of a workspace lie further up', t => {
  const { root, put } = folder(t, {
    'games/car/package.json': '{"scripts":{"dev":"vite"},"dependencies":{"three":"*"}}',
  })
  assert.throws(() => commandOf(join(root, 'games/car')), /not installed/)
  put('node_modules/three/package.json', '{}')
  assert.deepEqual(commandOf(join(root, 'games/car')), ['npm', 'run', 'dev'])
  // Yarn can do without that folder.
  const yarn = folder(t, {
    'package.json': '{"scripts":{"dev":"vite"},"dependencies":{"three":"*"}}',
    'yarn.lock': '',
    '.pnp.cjs': '',
  })
  assert.deepEqual(commandOf(yarn.root), ['yarn', 'run', 'dev'])
})

test('the agent has the model that the creator has chosen for it', t => {
  const { root, put } = folder(t)
  const before = { ...process.env }
  t.after(() => {
    for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ANTHROPIC_MODEL'])
      if (before[k] === undefined) delete process.env[k]
      else process.env[k] = before[k]
  })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: root, CODEX_HOME: root })
  delete process.env.ANTHROPIC_MODEL
  const none = { model: undefined, effort: undefined }
  assert.deepEqual([usual('claude'), usual('codex')], [none, none])
  // Somebody who has no settings may still have said it in the shell.
  process.env.ANTHROPIC_MODEL = 'sonnet'
  assert.equal(usual('claude').model, 'sonnet')
  delete process.env.ANTHROPIC_MODEL
  put('settings.json', '{"model":"opus","effortLevel":"high","hooks":{"Stop":[]}}')
  assert.deepEqual(usual('claude'), { model: 'opus', effort: 'high' })
  put('config.toml', 'model = "one"\nmodel_reasoning_effort = "low"\n\n[profiles.other]\nmodel = "two"\n')
  assert.deepEqual(usual('codex'), { model: 'one', effort: 'low' })
  put('config.toml', '[profiles.other]\nmodel = "two"\n')
  assert.deepEqual(usual('codex'), { model: undefined, effort: undefined })
})

test('programs come from the creator’s own setup, never from the game', t => {
  const game = folder(t, { 'threert-editor.json': '{}', 'tool.sh': '' }).root
  const own = folder(t)
  const file = join(own.root, 'setup.json')
  const read = value => {
    own.put('setup.json', JSON.stringify(value))
    return readSetup(game, file)
  }
  assert.deepEqual(readSetup(game, join(own.root, 'none.json')), { agent: 'claude', programs: [] })
  assert.equal(
    read({ agent: 'codex', programs: [{ run: 'shaper', use: 'Makes models.' }] }).programs[0].run,
    'shaper',
  )
  assert.throws(() => readSetup(game, join(game, 'threert-editor.json')), /lies in the game/)
  assert.throws(() => read({ programs: [{ run: join(game, 'tool.sh'), use: 'x' }] }), /lies in the game/)
  assert.throws(() => read({ programs: [{ run: 'a; rm -rf b', use: 'x' }] }), /shell/)
  assert.throws(() => read({ programs: [{ run: '/no/such/file', use: 'x' }] }), /there is no/)
  assert.throws(() => read({ programs: [{ run: 'bin/shaper', use: 'x' }] }), /whole path/)
  assert.throws(() => read({ programs: [{ run: 'C:\\tools\\shaper.exe', use: 'x' }] }), /C:\/tools/)
  assert.throws(() => read({ programs: [{ run: 'shaper', use: 'x', guide: 'shaper.md' }] }), /whole path/)
  assert.throws(() => read({ program: [] }), /"program"/)
})

test('the agent hears what was clicked, where from, and what the creator says', () => {
  const thing = {
    path: ['Scene', 'lamp'],
    kind: 'Mesh',
    at: [1, 2, 3],
    size: [1, 1, 1],
    made: ['u:4:1'],
    by: 'ray',
  }
  const text = mark({ n: 2, pixel: [0.5, 0.5], point: [1, 2, 3.456], things: [thing] }, () => [
    'src/lamp.js:4',
  ])
  assert.match(text, /Mark 2: the point \(1, 2, 3\.46\)/)
  assert.match(text, /Scene > lamp; .*put there by src\/lamp\.js:4/)
  assert.match(
    mark({ n: 1, pixel: [0, 0], things: [] }, () => []),
    /nothing was found/,
  )
  assert.match(
    told('bigger', [text], undefined, ['News.'], []),
    /^News\.\nMark 2[\s\S]*\nThe creator says: bigger$/,
  )
  assert.ok(!instructions([], '/w').includes('# Programs'))
  assert.match(instructions([{ run: 'shaper', use: 'Makes models.' }], '/w'), /- shaper: Makes models\./)
})

test('an answer has a form, or it is none', () => {
  const ask = { outcome: 'ask', say: 'Where?', wants: 'place', choices: [] }
  assert.deepEqual(answerOf(JSON.stringify(ask)), ask)
  assert.deepEqual(answerOf({ outcome: 'done', say: 'Bigger.', wants: 'words', choices: [] }), {
    outcome: 'done',
    say: 'Bigger.',
  })
  assert.throws(() => answerOf({ outcome: 'perhaps', say: 'x' }))
  const views = [
    { from: [0, 1, 2], to: [0, 1, 2] },
    { from: [0, 1], to: [0, 0, 0] },
    { from: [5, 2, 0], to: [0, 1, 0] },
  ]
  assert.deepEqual(answerOf({ outcome: 'done', say: 'Built.', views }).views, [
    { n: 0, from: [5, 2, 0], point: [0, 1, 0] },
  ])
  const play = [
    { keys: ['KeyS'], seconds: 3 },
    { keys: [], seconds: -1 },
    { keys: ['KeyS', 'KeyA'], seconds: 60 },
  ]
  assert.deepEqual(answerOf({ outcome: 'done', say: 'Free.', play }).play, [
    { keys: ['KeyS'], seconds: 3 },
    { keys: ['KeyS', 'KeyA'], seconds: 5 },
  ])
})

test('Codex gets pictures and goes on in the same thread', async t => {
  const { root, put, read } = folder(t)
  // In place of the command: it notes what it was called with.
  put(
    'codex',
    `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(join(root, 'calls'))}, JSON.stringify(process.argv.slice(2)) + '\\n')
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }))
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"outcome":"done","say":"Yes."}' } }))`,
  )
  chmodSync(join(root, 'codex'), 0o755)
  const { PATH } = process.env
  process.env.PATH = `${root}${delimiter}${PATH}`
  t.after(() => (process.env.PATH = PATH))
  const agent = new Codex(
    { agent: 'codex', programs: [] },
    { root, work: join(root, 'work'), instructions: '' },
  )
  for (const text of ['One.', 'Two.'])
    assert.equal((await agent.turn({ text, pictures: ['AAAA', 'BBBB'] }, () => {})).say, 'Yes.')
  const [first, second] = read('calls')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l))
  assert.ok(!first.includes('resume'))
  assert.deepEqual(second.slice(-3), ['resume', 'thread-1', '-'])
  // Whatever follows a picture is taken for another one, up to the next option.
  assert.match(second[second.lastIndexOf('-i') + 2], /^--/)
})

test('what Codex says about its failure reaches the creator', async t => {
  const { root, put } = folder(t)
  put(
    'codex',
    `#!${process.execPath}
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }))
console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'You have hit your limit.' } }))
process.exitCode = 1`,
  )
  chmodSync(join(root, 'codex'), 0o755)
  const { PATH } = process.env
  process.env.PATH = `${root}${delimiter}${PATH}`
  t.after(() => (process.env.PATH = PATH))
  const agent = new Codex(
    { agent: 'codex', programs: [] },
    { root, work: join(root, 'work'), instructions: '' },
  )
  await assert.rejects(
    agent.turn({ text: 'One.', pictures: [] }, () => {}),
    /You have hit your limit\./,
  )
})

test('files that cannot be read are found before the game is loaded', async t => {
  const { root } = folder(t, {
    'a.ts': 'const a: number = 1',
    'b.js': 'let = = 2',
    'e.js': 'export const e = <mesh scale={2} />',
    'c.json': '{',
    'd.glb': 'no model',
  })
  const wrong = await unreadable(
    root,
    ['a.ts', 'b.js', 'c.json', 'd.glb', 'e.js'].map(path => ({ path, kind: 'changed' })),
  )
  assert.deepEqual(
    wrong.map(w => w.split(':')[0]),
    ['b.js', 'c.json', 'd.glb'],
  )
  assert.match(wrong[0], /^b\.js:1: /)
})

test('the parts of a configuration that only names others are checked, too', async t => {
  const strict = '{"compilerOptions":{"strict":true,"composite":true,"types":[]},"include":["src"]}'
  const { root, put } = folder(t, {
    'package.json': '{}',
    'tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
    'tsconfig.app.json': strict,
    'src/a.ts': 'export const size: number = 1\n',
  })
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(
    dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
    join(root, 'node_modules/typescript'),
    'junction',
  )
  const check = () => types(root, join(folder(t).root, 'types.json'), new AbortController().signal)
  assert.deepEqual(await check(), [])
  put('src/a.ts', 'export const size: number = "large"\n')
  assert.match((await check()).join(), /^src\/a\.ts\(1,14\): error TS2322/)
})

test('only type errors that are new count, wherever the lines have moved to', () => {
  const old = 'src/a.ts(3,1): error TS1: x'
  assert.deepEqual(added([old], ['src/a.ts(9,1): error TS1: x', 'src/a.ts(4,1): error TS2: y']), [
    'src/a.ts(4,1): error TS2: y',
  ])
  assert.equal(added([old], [old, old]).length, 1)
})
