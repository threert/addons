// The editor's own page and what it says to the host. It has another address than the game, so that the game's scripts
// can neither read it nor speak for the creator.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import { join } from 'node:path'
import { type Plugin, build } from 'esbuild'
import type { Action, State } from '../messages.ts'
import { listen, shut } from './game.ts'

const HERE = join(import.meta.dirname, '..')
/** A long tape and its pictures. */
const MOST_BYTES = 256 * 1024 * 1024

/** The exporter of three.js asks for the whole library. Without a program for models it is left out. */
const ours = (models: boolean): Plugin => ({
  name: 'three',
  setup(b) {
    b.onResolve({ filter: /^three$/ }, () => ({ path: join(HERE, 'page/three.ts') }))
    if (!models)
      b.onLoad({ filter: /page[\\/]shape\.ts$/ }, () => ({
        contents: 'export const modelOf = async () => undefined',
      }))
  },
})

/** One of the two scripts that run in a browser. `models`: whether the game's page can write model files. */
export async function bundle(entry: 'page/index.ts' | 'ui/app.ts', models = false): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [join(HERE, entry)],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    plugins: [ours(models)],
  })
  return outputFiles[0]!.text.trim()
}

/** Inside of a script element, some words would end it. */
export const quoted = (script: string) => script.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')

export interface Page {
  /** With the key in it. Other users of the computer can reach this address, too. */
  url: string
  origin: string
  show(state: State): void
  close(): Promise<void>
}

export async function servePage(
  port: number,
  state: () => State,
  act: (action: Action) => Promise<string | undefined>,
): Promise<Page> {
  const key = randomBytes(24).toString('base64url')
  const script = await bundle('ui/app.ts')
  const style = readFileSync(join(HERE, 'ui/style.css'), 'utf8')
  /** The page that is open. There is one game, and one moment that it is held at. */
  let listener: ServerResponse | undefined
  const html = () => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<link rel="icon" href="data:,">
<title>${state().project.replace(/[<&]/g, '')} – editor</title>
<style>${style}</style>
</head>
<body>
<script>window.__key = ${JSON.stringify(key)}; window.__state = ${quoted(JSON.stringify(state()))}</script>
<script>${quoted(script)}</script>
</body>
</html>`

  const server = createServer(async (request, response) => {
    const url = URL.parse(request.url ?? '/', 'http://x')
    // A name that leads here from elsewhere is not this page's.
    if (!url || !/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? ''))
      return void response.writeHead(403).end('Open it by its number, 127.0.0.1.')
    if ((request.headers['x-key'] ?? url.searchParams.get('key')) !== key)
      return void response.writeHead(403).end('Open the address that the editor has named in the terminal.')
    if (url.pathname === '/' && request.method === 'GET') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
      })
      response.end(html())
      return
    }
    if (url.pathname === '/state') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      response.write(`data: ${JSON.stringify(state())}\n\n`)
      listener?.end('event: over\ndata: there\n\n')
      listener = response
      response.on('close', () => {
        if (listener === response) listener = undefined
      })
      return
    }
    if (url.pathname !== '/act' || request.method !== 'POST') return void response.writeHead(404).end()
    try {
      const problem = await act(JSON.parse(await body(request)))
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ problem }))
    } catch (e) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ problem: (e as Error).message }))
    }
  })
  const origin = `http://127.0.0.1:${await listen(server, port)}`
  return {
    url: `${origin}/?key=${key}`,
    origin,
    show: next => void listener?.write(`data: ${JSON.stringify(next)}\n\n`),
    close: () => shut(server),
  }
}

function body(request: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    const parts: Buffer[] = []
    let size = 0
    request.on('data', (d: Buffer) => {
      size += d.length
      if (size > MOST_BYTES) request.destroy(Error('Too much at once.'))
      else parts.push(d)
    })
    request.on('end', () => done(Buffer.concat(parts).toString('utf8')))
    request.on('error', fail)
  })
}
