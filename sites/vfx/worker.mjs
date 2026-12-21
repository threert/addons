import { files, prefix, mediaType, objectKey } from './media.mjs'

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    const name = pathname.slice(prefix.length)
    if (!pathname.startsWith(prefix) || !Object.hasOwn(files, name))
      return new Response('Not found', { status: 404 })
    const { sha256, bytes } = files[name]
    const headers = new Headers({
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Type': mediaType(name),
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      ETag: '"' + sha256 + '"',
    })
    if (request.headers.get('If-None-Match') === headers.get('ETag'))
      return new Response(null, { status: 304, headers })
    const head = request.method === 'HEAD'
    const file = await env.MEDIA[head ? 'head' : 'get'](objectKey(name))
    if (!file || file.size !== bytes)
      return new Response('Asset unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } })
    headers.set('Content-Length', String(bytes))
    return new Response(head ? null : file.body, { headers })
  },
}
