// The editor around a small game in a real browser, with both renderers of three.js. An agent is stood in for, so that
// the test needs none. WEBGPU_BROWSER_PATH names a browser if Chrome is not where it usually is.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { Stopped } from '../src/host/agent.ts'
import { edit } from '../src/host/edit.ts'

const three = dirname(createRequire(import.meta.url).resolve('three'))
const [WIDE, HIGH] = [1100, 640]

function project(build) {
  const root = mkdtempSync(join(tmpdir(), 'editor-game-'))
  cpSync(join(import.meta.dirname, 'fixtures/game'), root, { recursive: true })
  mkdirSync(join(root, 'three'))
  for (const f of readdirSync(three))
    if (/^three\.\w+\.js$/.test(f)) copyFileSync(join(three, f), join(root, 'three', f))
  const page = join(root, 'index.html')
  writeFileSync(page, readFileSync(page, 'utf8').replace('THREE_BUILD', build))
  return root
}
const filesOf = root =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => join(e.parentPath, e.name))
    .sort()
    .map(f => `${f} ${createHash('sha256').update(readFileSync(f)).digest('hex')}`)

/** Asks for a place first, then makes the player bigger, and wants to see it run. */
function agent(root) {
  const heard = []
  const file = join(root, 'main.js')
  const page = join(root, 'index.html')
  let end
  let say
  return {
    heard,
    async turn({ text, pictures }) {
      heard.push({ text, pictures })
      if (text.includes('Run far.')) {
        writeFileSync(file, readFileSync(file, 'utf8').replace('* 5 * dt', '* 50 * dt'))
        return { outcome: 'done', say: 'It runs.', play: [{ keys: ['KeyD'], seconds: 8 }] }
      }
      // It looks at that until it is stopped.
      if (heard.at(-2)?.text.includes('Run far.')) return new Promise((_, fail) => (end = fail))
      if (heard.length === 1)
        return { outcome: 'ask', say: 'Where should it be?', wants: 'place', choices: [] }
      // It is content with what it sees.
      if (text.includes('The game runs with your change')) return { outcome: 'done', say }
      const size = text.includes('Three times.') ? 3 : 2
      const old = readFileSync(file, 'utf8')
      // One object more before those that are placed by chance.
      const hat = size === 3 ? 'scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)))\n' : ''
      writeFileSync(
        file,
        old
          .replace(/PLAYER_SIZE = \d/, `PLAYER_SIZE = ${size}`)
          .replace('const crates', `${hat}const crates`),
      )
      // Two more cards before the others, and no button for the start. Then neither boots nor fog, and no second level.
      const menu = readFileSync(page, 'utf8')
      const card = name => `<button><i>0</i><b>${name}</b></button>`
      writeFileSync(
        page,
        size === 2
          ? menu
              .replace('<button><i>1</i>', `${card('Scarf')}${card('Gloves')}<button><i>1</i>`)
              .replace('id="start"', 'id="start" hidden')
          : menu
              .replace('<button><i>2</i><b>Boots</b></button>', '')
              .replace('<button><b>Level 2</b></button>', '')
              .replace('<label>', '<label hidden>'),
      )
      const play = [
        { keys: ['KeyD'], seconds: 1 },
        size === 3 ? { keys: ['KeyR'], seconds: 3 } : { keys: ['KeyA', 'Mouse'], seconds: 0.5 },
      ]
      say = `It is ${size === 3 ? 'three times' : 'twice'} as big.`
      // It looks at it from behind and above.
      const [, middle] = /Mesh.*?; middle at \(([^)]*)\)/.exec(heard[0].text)
      const point = middle.split(', ').map(Number)
      const from = point.map((v, i) => v + [1, 3, -6][i])
      return { outcome: 'done', say, play, views: [{ n: 0, from, point }] }
    },
    stop: async () => end?.(new Stopped()),
  }
}

/** The same, to the millimetre. */
function alike(now, before, message) {
  const settle = (a, b) => {
    if (typeof a === 'number') return Math.abs(a - b) < 1e-3 ? b : a
    if (Array.isArray(a)) return a.map((v, i) => settle(v, b?.[i]))
    return a && typeof a === 'object'
      ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, settle(v, b[k])]))
      : a
  }
  assert.deepEqual(settle(now, before), before, message)
}

async function run(browser, build, port, dense) {
  const root = project(build)
  const home = mkdtempSync(join(tmpdir(), 'editor-home-'))
  const before = filesOf(root)
  const standIn = agent(root)
  const editor = await edit({
    target: root,
    port,
    setup: { agent: 'claude', programs: [] },
    agent: standIn,
    home,
  })
  const page = await browser.newPage({ viewport: { width: WIDE, height: HIGH }, deviceScaleFactor: dense })
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => m.type() === 'error' && errors.push(m.text()))
  try {
    await page.goto(editor.url)
    const frame = () => page.frames().find(f => f.url().startsWith(editor.game) && f.parentFrame())
    const game = () => frame().evaluate(() => window.game())
    const wait = ms => page.waitForTimeout(ms)
    const picture = async () =>
      (await page.screenshot({ clip: { x: 200, y: 60, width: 400, height: 480 } })).toString('base64')
    /** How much of the player a picture for the agent shows. */
    const redIn = data =>
      page.evaluate(async data => {
        const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob())
        const paper = new OffscreenCanvas(image.width, image.height).getContext('2d')
        paper.drawImage(image, 0, 0)
        const all = paper.getImageData(0, 0, image.width, image.height).data
        let sum = 0
        for (let i = 0; i < all.length; i += 4)
          sum += all[i] > 90 && 2 * all[i + 1] < all[i] && 2 * all[i + 2] < all[i]
        return sum
      }, data)
    /** How much two pictures differ, from 0 to 255. */
    const unlike = (...pictures) =>
      page.evaluate(async all => {
        const [a, b] = await Promise.all(
          all.map(async data => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
            const paper = new OffscreenCanvas(image.width, image.height).getContext('2d')
            paper.drawImage(image, 0, 0)
            return paper.getImageData(0, 0, image.width, image.height).data
          }),
        )
        return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length
      }, pictures)
    await frame().waitForFunction(() => window.game?.().crates.length > 2)

    // It is played with its own keys.
    await page.mouse.move(400, 300)
    await page.keyboard.down('KeyD')
    await wait(600)
    await page.keyboard.up('KeyD')
    await wait(500)
    const played = await game()
    assert.ok(played.player[0] > 1.5, `the player went to ${played.player[0]}`)
    // The creator has gone elsewhere, comes back, pauses and plays on. The game hears that they are there again.
    await page.evaluate(() => document.activeElement.blur())
    await wait(100)
    assert.equal((await game()).menu.awake, false)
    await page.click('#pill')
    await page.click('text=Play on')
    await wait(100)
    assert.ok((await game()).menu.awake, 'the game is awake')
    for (const words of ['Start', 'Boots', 'Level 2', 'Fog']) await frame().click(`text=${words}`)
    await wait(200)
    const { menu } = await game()
    assert.deepEqual(menu, { awake: true, fog: 1, bought: 'Boots,Level 2', starts: 1 })

    // Paused, nothing of it moves, whatever the creator does.
    await page.keyboard.press('Backquote')
    await wait(200)
    const held = await game()
    const still = await picture()
    const frames = () => frame().evaluate(() => window.frames)
    const drawn = await frames()
    await page.mouse.click(WIDE / 2, HIGH * 0.5)
    await page.click('.chip button')
    assert.equal(await frames(), drawn, 'a click takes no frame of the game')
    await page.keyboard.down('KeyW')
    await wait(500)
    await page.keyboard.up('KeyW')
    alike(await game(), held, 'a paused game stands still')
    assert.ok((await unlike(await picture(), still)) > 5, 'the creator flies')
    await page.click('#home')
    await wait(200)
    assert.ok((await unlike(await picture(), still)) < 0.1, 'the game’s own view is the same as before')
    // A button that they have clicked doesn't keep the keys for itself.
    for (const button of [undefined, '#fold']) {
      if (button) await page.click(button)
      const before = await picture()
      await page.keyboard.press('KeyW', { delay: 300 })
      assert.ok(
        (await unlike(await picture(), before)) > 3,
        `they fly on after a click on ${button ?? '#home'}`,
      )
    }
    await page.click('#fold')
    await page.click('#home')
    await wait(200)

    // The window gets another size, and the held picture fills it. The ground is in both corners below.
    const corner = async (x, y) => unlike(await dot(x, y), await dot(40, HIGH - 40))
    const dot = async (x, y) =>
      (await page.screenshot({ clip: { x, y, width: 8, height: 8 } })).toString('base64')
    await page.setViewportSize({ width: WIDE + 200, height: HIGH + 80 })
    await page.click('#fold')
    await wait(400)
    assert.ok((await corner(WIDE + 150, HIGH - 40)) < 40, 'no part of a larger window stays empty')
    await page.click('#fold')
    await page.setViewportSize({ width: WIDE, height: HIGH })
    await wait(300)
    assert.ok((await unlike(await picture(), still)) < 0.1, 'and back')

    // It goes on as if nothing had happened, also after a click.
    await page.mouse.click(WIDE / 2, HIGH * 0.5)
    await page.waitForSelector('.chip')
    await page.click('text=Play on')
    await wait(400)
    assert.equal(await frame().evaluate(() => document.adoptedStyleSheets.length), 0)
    const after = await game()
    // The pause took longer than a second. A slow start of the game is its own affair.
    assert.ok(after.longest < Math.max(0.6, held.longest + 0.01), `a step of ${after.longest} s`)
    assert.ok(after.crates.length >= held.crates.length)

    // A wish of two rounds.
    await page.keyboard.press('Backquote')
    await wait(200)
    const there = await game()
    await page.mouse.click(20, 18)
    await page.waitForSelector('.chip >> text=/after \\d+ s/')
    await page.click('.chip button')
    await page.mouse.click(...(await frame().evaluate(() => window.smoke())))
    await page.waitForSelector('.chip >> text=smoke')
    await page.click('.chip button')
    await page.mouse.click(WIDE / 2, HIGH * 0.5)
    await page.waitForSelector('.chip')
    await page.keyboard.type('Twice as big, and over there.')
    await page.keyboard.press('Enter')
    await page.waitForSelector('text=Where should it be?')
    await page.mouse.click(300, 560)
    await page.waitForSelector('.chip')
    await page.keyboard.type('Here.')
    await page.keyboard.press('Enter')
    await page.waitForSelector('text=It is twice as big.', { timeout: 60_000 })
    const [first, second, third] = standIn.heard
    assert.match(first.text, /Group "player" > Mesh.*main\.js:3\d/)
    assert.match(second.text, /Mesh "ground"/)
    // A hint of the game that has faded away is not there to read.
    assert.match(first.text, /Words on the page: \d+ after \d+ s Fog 1 Hat 2 Boots Level 1 Level 2 Level 3\n/)
    assert.ok(first.pictures.length === 2 && first.pictures.every(p => p.startsWith('/9j/')))
    assert.equal(editor.desk.state.wishes.length, 1, 'two rounds are one wish')

    // The agent has seen it run to the right and half the way back.
    assert.equal(third.pictures.length, 7)
    const ways = third.text.matchAll(/That is ([\d.]+) from.* on the way is ([\d.]+)\./g)
    const [[, net, far], [, less]] = [...ways].map(w => w.map(Number))
    assert.ok(net > 4 && net < 6 && far >= net && less > 1.5 && less < 3.5, `it ran ${net}, ${less}`)
    assert.match(third.text, /KeyA and Mouse down for 0\.\d+ s, picture 7\./)
    // What they had pointed at is shown again from close by. It is as large there, however coarse the screen is.
    assert.match(third.text, /The next 2 show from close by what is around mark \d and mark \d now\./)
    const [whole, piece, now, behind] = await Promise.all(
      [...first.pictures, third.pictures[2], third.pictures[4]].map(redIn),
    )
    assert.ok(Math.abs(piece / whole - 4) < 0.4, `${piece / whole} times as much of it in the piece`)
    assert.ok(now / piece > 2.5 && now / piece < 5, `${now / piece} times as much of it after the change`)
    // From behind and nearer by, where it wanted to look.
    assert.ok(behind / whole > 6, `${behind / whole} times as much of it from there`)

    // The changed game is where the creator was. Nothing that the agent has played is in it, or kept. Boots are still
    // boots, and nobody can press a button that is not there any more.
    await page.waitForFunction(() => !document.body.classList.contains('returning'))
    const back = await game()
    assert.equal(back.size, 2)
    const begun = { ...menu, starts: 0 }
    alike({ ...back, size: 1, longest: 0 }, { ...there, menu: begun, longest: 0 })

    // It was not enough yet.
    await page.click('text=Go on with this')
    await page.keyboard.type('Three times.')
    await page.keyboard.press('Enter')
    await page.waitForSelector('text=It is three times as big.', { timeout: 60_000 })
    await page.waitForFunction(() => !document.body.classList.contains('returning'))
    alike(
      { ...(await game()), size: 1, longest: 0 },
      { ...there, menu: { ...begun, bought: '', fog: 0 }, longest: 0 },
      'one more object moves no other',
    )
    assert.equal((await game()).size, 3)
    assert.equal(editor.desk.state.wishes.length, 1)
    // One of the agent's keys has lost it the round. That was not the creator's.
    assert.match(standIn.heard.at(-1).text, /not to the end[\s\S]*KeyD down for 1[\s\S]*KeyR down for /)
    assert.equal(await frame().evaluate(() => window.lost()), 0)

    // One step back, and every file is as it was. So is what they had bought, though they have looked around in a game
    // that does not have it.
    await page.keyboard.press('KeyW', { delay: 300 })
    await page.click('#home')
    await page.click('text=Undo')
    await page.waitForFunction(() => document.body.classList.contains('returning'))
    await page.waitForFunction(() => !document.body.classList.contains('returning'))
    alike({ ...(await game()), longest: 0 }, { ...there, longest: 0 })
    assert.deepEqual(filesOf(root), before, 'nothing of the editor is left in the project')

    // The creator stops the agent while it plays, or while it looks at what came of that.
    const starts = async () => (await page.context().cookies()).find(c => c.name === 'starts')?.value
    const started = await starts()
    assert.ok(started > 0)
    await page.fill('textarea', 'Run far.')
    await page.keyboard.press('Enter')
    await page.waitForSelector('text=Trying it out for the agent')
    assert.equal(await starts(), started, 'what is played for the agent counts as no start')
    await page.click('#cover >> text=Stop the change').catch(() => page.click('.doing >> text=Stop'))
    await page.waitForSelector('text=Stopped. Nothing of it is in the game.')
    await page.waitForFunction(() => !document.body.classList.contains('returning'))
    alike({ ...(await game()), longest: 0 }, { ...there, longest: 0 }, 'a stopped trial leaves nothing')
    assert.deepEqual(filesOf(root), before)

    // Without a tape, as after a very long game, nothing can be tried. What is saved then is the creator's.
    const saved = Number(await starts())
    editor.desk.play = [{ keys: ['KeyD'], seconds: 1 }]
    const last = frame()
    await page.click('text=Restart')
    while (!frame() || frame() === last) await wait(50)
    await frame().click('text=Start')
    await frame().waitForFunction(() => window.game?.().menu.starts === 1)
    assert.equal(Number(await starts()), saved + 1, 'a start of the creator counts')
    assert.deepEqual(errors, [])
  } catch (e) {
    await page.screenshot({ path: join(tmpdir(), `editor-${build}.png`) })
    console.error(`${build}: ${errors.join('\n')}`)
    throw e
  } finally {
    await page.close()
    await editor.close()
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true })
  }
}

const executablePath = process.env.WEBGPU_BROWSER_PATH
const channel = process.env.WEBGPU_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome')
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : { channel }),
  args: ['--mute-audio'],
})
try {
  const runs = ['three.webgpu.js', 'three.module.js'].map(async (build, i) => {
    const from = performance.now()
    // One of them on a screen with twice as many pixels as the game draws.
    await run(browser, build, 5470 + i * 10, 1 + i)
    console.log(
      `${build}: played, paused, changed, brought back (${Math.round(performance.now() - from)} ms)`,
    )
  })
  // Both to their end, so that nothing of either is left behind.
  for (const { reason } of await Promise.allSettled(runs)) if (reason) throw reason
} finally {
  await browser.close()
}
