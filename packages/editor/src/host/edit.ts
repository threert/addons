// Puts the parts together: the game's server, the editor's page and the desk between them.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Start, State } from '../messages.ts'
import { type Agent, Claude, Codex } from './agent.ts'
import { instructions } from './brief.ts'
import { Desk } from './desk.ts'
import { commandOf, serveGame } from './game.ts'
import { bundle, quoted, servePage } from './serve.ts'
import type { Setup } from './setup.ts'

export interface EditOptions {
  /** The game's folder, or its page. */
  target: string
  /** The project's command that serves the game, such as `dev`. */
  command?: string
  /** Hears what that command says. */
  log?(line: string): void
  /** Each game has its own if none is named, as a browser keeps what a game saves by its address. */
  port?: number
  setup: Setup
  /** In place of the one that the setup names. */
  agent?: Agent
  /** Where the editor remembers its wishes. */
  home?: string
}

/** Two editors of one game would take each other's work for their own. */
const open = new Set<string>()
function lock(home: string): () => void {
  mkdirSync(home, { recursive: true })
  const file = join(home, 'open')
  for (;;) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' })
      open.add(file)
      return () => {
        open.delete(file)
        rmSync(file, { force: true })
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    const other = Number(readFileSync(file, 'utf8'))
    if (other === process.pid ? open.has(file) : runs(other))
      throw Error(`This game is open in another editor already (process ${other}). End that one first.`)
    // That one has ended without a word.
    rmSync(file, { force: true })
  }
}
function runs(process_: number): boolean {
  try {
    return !!process_ && process.kill(process_, 0)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Each game has two ports of its own, as a browser keeps what a game saves by its address. */
function portOf(place: string, chance: number): number {
  const read = (folder: string) => {
    const file = join(folder, 'port')
    return existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
  }
  const known = read(place)
  if (known) return known
  const others = readdirSync(dirname(place)).map(n => read(join(dirname(place), n)))
  let port = 5270 + 2 * (chance % 300)
  while (others.includes(port)) port += 2
  writeFileSync(join(place, 'port'), String(port))
  return port
}

/** The page of a game that is plain files. */
function pageOf(root: string): string {
  const pages = readdirSync(root).filter(n => /\.html?$/i.test(n))
  if (pages.includes('index.html')) return 'index.html'
  if (pages.length === 1) return pages[0]!
  throw Error(
    `${root} has no "dev" command and ${pages.length ? 'several pages' : 'no page'}. Name the folder that "npm run dev" works in, or a page.`,
  )
}

export async function edit({ target, command, log, port: wanted, setup, agent, home }: EditOptions) {
  const path = realpathSync(target)
  const folder = statSync(path).isDirectory()
  const root = folder ? path : dirname(path)
  const page = !folder ? basename(path) : commandOf(root, command) ? undefined : pageOf(root)
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 8)
  const id = `${basename(root)}-${hash}`
  const place = home ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'threert-editor', id)
  const work = join(tmpdir(), 'threert-editor', id)
  mkdirSync(work, { recursive: true })
  const ends: (() => unknown)[] = [lock(place)]
  const close = async () => {
    for (const end of ends.splice(0).reverse()) await end()
  }
  try {
    return await start()
  } catch (e) {
    await close()
    throw e
  }

  async function start() {
    const port = wanted ?? portOf(place, Number.parseInt(hash, 16))
    const probe = quoted(await bundle('page/index.ts', setup.programs.length > 0))
    let desk: Desk | undefined
    let editor = ''
    // The game's address stays the same from one time to the next, and with it what the game keeps in the browser.
    const game = await serveGame({
      root,
      page,
      command,
      log,
      port: port + 1,
      editor: () => editor,
      script() {
        const start: Start = { editor, ...desk?.forPage() }
        const given = JSON.stringify(start).replace(/</g, '\\u003c')
        return `window.__threertEditor=${given};${probe} //# sourceURL=threert-editor.js`
      },
    })
    ends.push(() => game.close())
    const settings = { root, work, instructions: instructions(setup.programs, work) }
    let show = (_: State) => {}
    desk = new Desk({
      root,
      home: place,
      work,
      game: game.url,
      name: basename(root),
      agentName: `${setup.agent} with ${setup.model ?? 'its default model'}`,
      models: setup.programs.length > 0,
      agent: agent ?? (setup.agent === 'codex' ? new Codex(setup, settings) : new Claude(setup, settings)),
      source: address => game.source(address),
      changed: s => show(s),
    })
    const own = desk
    ends.push(() => own.close())
    const served = await servePage(
      port,
      () => own.state,
      a => own.act(a),
    )
    ends.push(() => served.close())
    editor = served.origin
    show = s => served.show(s)
    return { url: served.url, game: game.url, desk: own, close }
  }
}
