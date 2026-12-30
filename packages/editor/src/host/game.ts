// Serves the game the way its author does: by the project's own command, `npm run dev`, or as plain files. A relay in
// front of it puts one script before the page's first one. Nothing is written into the project, and a build never comes
// through here.
import { spawn, type ChildProcess } from 'node:child_process'
import { createReadStream, existsSync, globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
  request as ask,
} from 'node:http'
import { SourceMap } from 'node:module'
import { connect } from 'node:net'
import { type Duplex, pipeline } from 'node:stream'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'

export interface Game {
  url: string
  /** Where a line of a served script is in the project: `src/car.ts:84`. */
  source(address: string): Promise<string | undefined>
  close(): Promise<void>
}
export interface GameOptions {
  root: string
  /** The page of a game of plain files. Without one, the project's own command serves the game. */
  page?: string
  /** Which of the project's commands that is. */
  command?: string
  port: number
  /** The script for the page that is loaded next. */
  script(): string
  /** The address of the only page that may have the game in a frame. */
  editor(): string
  /** Hears what the project's command says. */
  log?(line: string): void
}

const KINDS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

/** The project's command that serves the game while one works on it, or nothing if there is none. */
export function commandOf(root: string, wanted?: string): string[] | undefined {
  const manifest = join(root, 'package.json')
  const { scripts = {} } = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {}
  const name = wanted ?? ['dev', 'start', 'serve'].find(n => scripts[n])
  if (!name) return
  if (!scripts[name])
    throw Error(`${manifest} has no script "${name}". It has ${Object.keys(scripts).join(', ') || 'none'}.`)
  const has = (file: string) => existsSync(join(root, file))
  const by = has('pnpm-lock.yaml')
    ? 'pnpm'
    : has('yarn.lock')
      ? 'yarn'
      : has('bun.lock') || has('bun.lockb')
        ? 'bun'
        : 'npm'
  const { dependencies, devDependencies } = JSON.parse(readFileSync(manifest, 'utf8'))
  // In a workspace they lie further up.
  let at = root
  // Yarn may keep a list of them instead.
  const installed = () => ['node_modules', '.pnp.cjs'].some(name => existsSync(join(at, name)))
  while (!installed() && dirname(at) !== at) at = dirname(at)
  if ((dependencies || devDependencies) && !installed())
    throw Error(`The packages of this game are not installed. Run "${by} install" in ${root} first.`)
  return [by, 'run', name]
}

/** A name in place of the number would be a page elsewhere that has found a way in. */
const isOurs = ({ headers }: IncomingMessage) => /^127\.0\.0\.1:\d+$/.test(headers.host ?? '')

const PLACE = /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:\d+)?([/?#][^\s)'"`,;<>\]}]*)?/g
/** Some name only their port: "Server listening on port 3000". */
const PORT = /\b(?:listening|running|serving|started|ready)\b.*?(?:\bport|\bon|:)\W{0,3}(\d{4,5})\b/i
/** So long another server may take to name its whole address, in milliseconds. */
const BARE = 3000
/** After so long without a page the creator hears what is waited for, in milliseconds. */
const PATIENCE = 10_000
/** The rest of a line that comes in pieces is there by then. */
const PIECES = 300

/** Starts the project's command and waits for the address that it names. That may take minutes, if it prepares files. */
function serve(
  root: string,
  command: string[],
  log: (line: string) => void,
): Promise<{ from: URL; child: ChildProcess }> {
  const [file, ...args] = command
  // In a group of its own, so that all that it starts ends with it.
  const detached = process.platform !== 'win32'
  const env = {
    ...process.env,
    BROWSER: 'none',
    NO_COLOR: '1',
    FORCE_COLOR: undefined,
    // Python keeps to itself for a long time what it writes to a pipe.
    PYTHONUNBUFFERED: '1',
  }
  const child = spawn(file!, args, {
    cwd: root,
    env,
    detached,
    shell: !detached,
    // Some servers end when nobody can write to them.
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  // However this process ends, short of being killed.
  const orphan = () => kill(child)
  process.once('exit', orphan)
  child.once('close', () => process.off('exit', orphan))
  return new Promise((done, fail) => {
    const said: string[] = []
    const named = new Set<string>()
    let settled = false
    /** The first that was a whole address, not only a port. */
    let whole: string | undefined
    const settle = (address: string) => {
      if (settled) return
      settled = true
      if (address.startsWith('http:')) return done({ from: new URL(address), child })
      void end(child)
      fail(
        Error(
          'The game is served over https, and the editor can only stand in front of http. Turn https off for this command.',
        ),
      )
    }
    /** The game's own API may name an address, too, and be the first. The game is the one that has a page. */
    const ask = async (address: string, bare: boolean) => {
      const headers = { accept: 'text/html,*/*' }
      while (!settled) {
        const answer = await fetch(address, { headers }).catch(() => undefined)
        void answer?.body?.cancel()
        if (answer?.ok && /html/.test(answer.headers.get('content-type') ?? '')) {
          // A server that names only its port may stand beside the game's own, and give out an old build.
          if (bare) await sleep(BARE)
          if (bare && whole) await sleep(BARE)
          // Some tools have a page as well. They name it after the game's, and it may be there sooner.
          else if (!bare && address !== whole) await sleep(1000)
          settle(address)
        }
        await sleep(300)
      }
    }
    const remind = () => {
      if (settled) return
      const all = [...named]
      // Nobody here can look into those.
      if (all.length && all.every(a => a.startsWith('https:'))) settle(all[0]!)
      else if (all.length) log(`The editor waits for a page at ${all.join(' or ')}.`)
      else
        log(
          'The editor waits for this command to name an address, such as http://localhost:3000. If the game is plain files, give the editor its page instead.',
        )
    }
    setTimeout(remind, PATIENCE).unref()
    const seek = (text: string) => {
      // One that somebody else has there is not the game.
      const line = text.replace(/\S+ is (already )?in use\b/gi, '')
      const port = /\balready\b|https?:/i.test(line) ? undefined : line.match(PORT)?.[1]
      for (const [place] of (port ? `http://localhost:${port}` : line).matchAll(PLACE)) {
        const found = place.replace(/[.:!?]+$/, '').replace(/\/\/(0\.0\.0\.0|\[::\])/, '//127.0.0.1')
        if (settled || named.has(found)) continue
        named.add(found)
        if (!port) whole ??= found
        void ask(found, !!port)
        if (named.size === 1) setTimeout(remind, PATIENCE).unref()
      }
    }
    const hear = (text: string) => {
      const line = stripVTControlCharacters(text)
      if (!line.trim()) return
      said.push(line)
      log(line)
      seek(line)
    }
    for (const out of [child.stdout!, child.stderr!]) {
      let rest = ''
      let late: ReturnType<typeof setTimeout> | undefined
      out.setEncoding('utf8').on('data', (data: string) => {
        clearTimeout(late)
        const lines = (rest + data).split('\n')
        rest = lines.pop()!
        for (const l of lines) hear(l)
        // There may be no end of the line. What is there is not lost if more of it comes.
        late = setTimeout(() => seek(stripVTControlCharacters(rest)), PIECES)
      })
      out.on('end', () => hear(rest))
    }
    child.on('error', () => fail(Error(`"${file}" was not found.`)))
    child.on('close', code => {
      settled = true
      fail(Error(`"${command.join(' ')}" ended (${code}):\n${said.slice(-12).join('\n')}`))
    })
  })
}

/** With all that it has started. */
function kill(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (process.platform === 'win32') return void spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
  try {
    process.kill(-child.pid!, signal)
  } catch {
    // It has ended by itself.
  }
}

/** A command that takes no notice is ended by force. */
async function end(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  const over = new Promise(done => child.once('close', done))
  kill(child)
  const late = setTimeout(() => kill(child, 'SIGKILL'), 3000)
  await over
  clearTimeout(late)
}

export async function serveGame({
  root,
  page,
  command,
  port,
  script,
  editor,
  log = () => {},
}: GameOptions): Promise<Game> {
  const own = page ? undefined : commandOf(root, command)
  if (!page && !own) throw Error(`${root} has no command that serves it.`)
  const running = own && (await serve(root, own, log))
  const texts = new Map<string, Promise<string>>()
  /** With each new page, the lines of its scripts may be others. */
  const fresh = (html: string) => {
    texts.clear()
    return inject(html, script())
  }
  const framed = () => ({
    'cache-control': 'no-store',
    'content-security-policy': `frame-ancestors ${editor()}`,
  })
  const server = createServer((request, response) => {
    if (!isOurs(request)) response.writeHead(403).end()
    // One that keeps the game's files would go on giving out the old ones, and to the next game at this address as well.
    // This one keeps nothing, and takes the place of one that is there already.
    else if (request.headers['service-worker'] === 'script')
      response.writeHead(200, { 'content-type': KINDS['.js'] }).end('self.skipWaiting()')
    else if (running) relay(running.from, request, response, fresh, framed)
    else files(root, request, response, fresh, framed)
  })
  const open = new Set<Duplex>()
  // What a dev server tells its page as it goes. The page's script leaves out what would load the game again.
  if (running)
    server.on('upgrade', (request, socket, head) => {
      if (!isOurs(request) || request.headers.origin !== `http://${request.headers.host}`)
        return void socket.destroy()
      const to = connect(Number(running.from.port || 80), hostOf(running.from), () => {
        const lines = Object.entries(headersFor(running.from, request)).flatMap(([k, v]) =>
          [v].flat().map(x => `${k}: ${x}`),
        )
        to.write(`GET ${request.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`)
        to.write(head)
        socket.pipe(to).pipe(socket)
      })
      const over = () => {
        socket.destroy()
        to.destroy()
      }
      for (const s of [socket, to]) s.on('error', over).on('close', over)
      open.add(socket)
      socket.on('close', () => open.delete(socket))
    })
  const at = await listen(server, port).catch(async e => {
    if (running) await end(running.child)
    throw e
  })
  if (port && at !== port)
    log(
      `Port ${port} is taken by something else. What this game has saved in the browser before is not there now.`,
    )
  const first = running
    ? running.from.href.slice(running.from.origin.length)
    : page === 'index.html'
      ? '/'
      : `/${encodeURI(page!)}`
  return {
    url: `http://127.0.0.1:${at}${first}`,
    async source(address) {
      const [, link, line, column] = /^(.*):(\d+):(\d+)$/.exec(address) ?? []
      if (!link) return
      const url = new URL(link)
      if (url.port !== String(at)) return
      if (!texts.has(link))
        texts.set(
          link,
          fetch(url).then(r => (r.ok ? r.text() : '')),
        )
      return find(root, url, await texts.get(link)!, Number(line), Number(column))
    },
    async close() {
      if (running) await end(running.child)
      for (const s of open) s.destroy()
      await shut(server)
    },
  }
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')
/** To the dev server, the page looks like its own. */
function headersFor(from: URL, { headers }: IncomingMessage) {
  const out: IncomingMessage['headers'] = { ...headers, host: from.host }
  const own = `http://${headers.host}`
  // A page from elsewhere is still one from elsewhere.
  if (out.origin === own) out.origin = from.origin
  if (out.referer?.startsWith(`${own}/`)) out.referer = from.origin + out.referer.slice(own.length)
  return out
}

/** Whether a browser asks for a page in a frame, and not a script of the game for a piece of text. Whoever opens the
 *  game's address by itself gets the game as it is. */
const isPage = ({ headers }: IncomingMessage) => /^i?frame$/.test(String(headers['sec-fetch-dest']))

type Fresh = (html: string) => string
type Framed = () => Record<string, string>
/** Some servers start anew when a file has changed. So often, and so many milliseconds apart, they are asked again. */
const [TRIES, APART] = [20, 250]

function relay(
  from: URL,
  request: IncomingMessage,
  response: ServerResponse,
  fresh: Fresh,
  framed: Framed,
  tries = TRIES,
) {
  const page = isPage(request)
  const headers = headersFor(from, request)
  // The page itself is needed whole and readable.
  if (page) for (const k of ['accept-encoding', 'if-none-match', 'if-modified-since']) delete headers[k]
  const options = {
    host: hostOf(from),
    port: from.port || 80,
    path: request.url,
    method: request.method,
    headers,
  }
  const asked = ask(options, answer => {
    const out = { ...answer.headers }
    if (out.location?.startsWith(from.origin)) out.location = out.location.slice(from.origin.length) || '/'
    const status = answer.statusCode ?? 502
    // Neither a way to another address nor a message about an error is the game's page.
    if (!page || status >= 300 || !out['content-type']?.startsWith('text/html')) {
      // What the agent has changed must not come from the browser's own store.
      if (!/immutable|no-store/.test(out['cache-control'] ?? '')) out['cache-control'] = 'no-cache'
      response.writeHead(status, out)
      answer.on('error', () => response.destroy()).pipe(response)
      return
    }
    const parts: Buffer[] = []
    answer.on('error', () => response.destroy())
    answer.on('data', (d: Buffer) => parts.push(d))
    answer.on('end', () => {
      for (const k of ['content-length', 'transfer-encoding', 'etag', 'x-frame-options']) delete out[k]
      response.writeHead(status, { ...out, ...framed() })
      response.end(fresh(Buffer.concat(parts).toString('utf8')))
    })
  })
  const over = () => asked.destroy()
  asked.on('error', (e: NodeJS.ErrnoException) => {
    response.off('close', over)
    if (response.closed) return
    if (e.code === 'ECONNREFUSED' && request.method === 'GET' && tries)
      setTimeout(() => relay(from, request, response, fresh, framed, tries - 1), APART)
    else if (response.headersSent) response.destroy()
    else response.writeHead(502).end('The game’s own server does not answer.')
  })
  // The page may go before it has all of it. Some servers can't do anything else until then.
  response.on('close', over)
  request.pipe(asked)
}

/** The line of the project's file that a served line comes from. Whatever a dev server calls a file, its text says which
 *  one it is. */
function find(root: string, url: URL, text: string, line: number, column: number): string | undefined {
  const inline = /\/\/# sourceMappingURL=data:application\/json;[^,]*base64,([\w+/=]+)\s*$/.exec(text)?.[1]
  const map = inline && JSON.parse(Buffer.from(inline, 'base64').toString('utf8'))
  const entry = map && new SourceMap(map).findEntry(line - 1, column - 1)
  const known =
    entry?.originalSource === undefined
      ? undefined
      : (entry as { originalSource: string; originalLine: number })
  const name = known ? known.originalSource : decodeURIComponent(url.pathname)
  const whole: string | undefined = known && map.sourcesContent?.[map.sources.indexOf(known.originalSource)]
  const at = known ? known.originalLine + 1 : line
  const wanted = (whole ?? text).split('\n')[at - 1]?.trim()
  const pattern = `**/${(basename(name) || 'index.html').replace(/[[\]{}()*?!]/g, '?')}`
  const made = (path: string) => Number(/(^|[\\/])(dist|build|out)[\\/]/.test(path))
  const like = globSync(pattern, {
    cwd: root,
    exclude: n => /^(node_modules|\..*)$/.test(basename(String(n))),
  })
    // The author's own file, and not a copy that a build has made.
    .sort((a, b) => made(a) - made(b))
    .map(path => ({ path, text: readFileSync(join(root, path), 'utf8') }))
    .filter(f => name.endsWith(basename(f.path)) || !basename(name))
  const same =
    like.find(f => f.text === whole) ?? like.find(f => f.text.split('\n')[at - 1]?.trim() === wanted)
  return same && `${same.path.split(sep).join('/')}:${at}`
}

/** A link may lead out of the project. */
const within = (root: string, file: string) => realpathSync(file).startsWith(realpathSync(root) + sep)

/** Puts a script in front of everything that a page runs. It is one line, so that all others keep their numbers. */
export function inject(html: string, script: string): string {
  const tag = `<script>${script}</script>`
  const head =
    /<head(\s[^>]*)?>/i.exec(html) ?? /<html(\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  const at = head ? head.index + head[0].length : 0
  return html.slice(0, at) + tag + html.slice(at)
}

function files(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  fresh: Fresh,
  framed: Framed,
) {
  let path: string
  try {
    path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)
  } catch {
    return void response.writeHead(400).end()
  }
  let file = resolve(root, `.${path}`)
  const stat = () => (existsSync(file) ? statSync(file) : undefined)
  if (stat()?.isDirectory()) file = join(file, 'index.html')
  const found = stat()
  // Hidden files are none of a game's.
  if (!found?.isFile() || !within(root, file) || /[\\/]\./.test(path))
    return void response.writeHead(404).end()
  const type = KINDS[extname(file).toLowerCase()] ?? 'application/octet-stream'
  const head = { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' }
  if (type.startsWith('text/html') && isPage(request)) {
    response.writeHead(200, { ...head, ...framed() }).end(fresh(readFileSync(file, 'utf8')))
    return
  }
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '') ?? []
  if (from || to) {
    const first = from ? Number(from) : Math.max(0, found.size - Number(to))
    const last = from && to ? Math.min(Number(to), found.size - 1) : found.size - 1
    if (first > last) return void response.writeHead(416, { 'content-range': `bytes */${found.size}` }).end()
    const range = `bytes ${first}-${last}/${found.size}`
    response.writeHead(206, { ...head, 'content-range': range, 'content-length': last - first + 1 })
    pipeline(createReadStream(file, { start: first, end: last }), response, () => {})
    return
  }
  response.writeHead(200, { ...head, 'content-length': found.size })
  // A file can be gone by now, or the page: neither ends the editor.
  pipeline(createReadStream(file), response, () => {})
}

export function shut(server: Server): Promise<void> {
  return new Promise(done => {
    server.close(() => done())
    server.closeAllConnections()
  })
}

/** Listens on a port of this computer only, or on any free one. The next one may be another game's. */
export function listen(server: Server, port: number): Promise<number> {
  return new Promise((done, fail) => {
    const attempt = (p: number) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && p) attempt(0)
        else fail(e)
      })
      server.listen(p, '127.0.0.1', () => {
        server.removeAllListeners('error')
        done((server.address() as { port: number }).port)
      })
    }
    attempt(port)
  })
}
