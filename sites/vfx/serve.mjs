import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { files, prefix } from './media.mjs'
import worker from './worker.mjs'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}
const port = Number(process.env.PORT || 4173)
const address = 'http://127.0.0.1:' + port

async function handle(req) {
  const url = new URL(req.url, address)
  const path = url.pathname
  if (!['GET', 'HEAD'].includes(req.method) || url.origin !== address)
    return new Response(null, { status: 405 })
  if (path === '/favicon.ico') return new Response(null, { status: 204 })
  const name = path.slice(prefix.length)
  if (path.startsWith(prefix) && Object.hasOwn(files, name)) {
    const local = join(import.meta.dirname, '.cache/media', name)
    try {
      const { size } = await stat(local)
      const MEDIA = { head: async () => ({ size }), get: async () => ({ size, body: await readFile(local) }) }
      return worker.fetch(new Request(url, { method: req.method, headers: req.headers }), { MEDIA })
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return fetch('https://vfx.threert.dev' + path, { method: req.method, redirect: 'error' })
    }
  }
  const file =
    path === '/'
      ? 'index.html'
      : /^\/vfx(?:\/[a-z0-9-]+)?$/.test(path)
        ? path.slice(1) + '.html'
        : /^\/(?:renderer\.js|library\.js|design\.css|effects\/[a-z0-9-]+\.js|chunks\/[a-zA-Z0-9_-]+\.js)$/.test(
              path,
            )
          ? path.slice(1)
          : null
  if (!file) return new Response(null, { status: 404 })
  const content = await readFile(join(import.meta.dirname, 'dist', file))
  return new Response(req.method === 'HEAD' ? null : content, {
    headers: { 'Content-Type': types[extname(file)], 'Cache-Control': 'no-store' },
  })
}
createServer(async (req, res) => {
  try {
    const response = await handle(req)
    const body = Buffer.from(await response.arrayBuffer())
    const headers = Object.fromEntries(response.headers)
    delete headers['content-encoding']
    delete headers['transfer-encoding']
    if (req.method !== 'HEAD') headers['content-length'] = String(body.length)
    res.writeHead(response.status, headers)
    res.end(body)
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 502)
    res.end('Not available')
  }
}).listen(port, '127.0.0.1', () => console.log(address))
