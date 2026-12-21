import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { discover, model } from './model.mjs'
import { files, prefix, objectKey } from './media.mjs'
import { checkAccount, syncMedia } from './setup.mjs'
import worker from './worker.mjs'
import config from './wrangler.json' with { type: 'json' }

const origin = 'https://vfx.threert.dev'
const dist = join(import.meta.dirname, 'dist')
const read = file => readFile(join(dist, file), 'utf8')
test('a new folder is discoverable without running its renderer or registering the display name', async () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'vfx-discovery-'))
  try {
    const folder = join(temp.path, 'test-arc')
    writeFileSync(join(temp.path, 'package.json'), JSON.stringify({ type: 'module' }))
    mkdirSync(folder)
    writeFileSync(
      join(folder, 'meta.ts'),
      "export default {name:'Lightning Arc',description:'A brief flash.',scene:'thunder',type:['Beams'],element:['Lightning'],style:['Stylized']}",
    )
    writeFileSync(join(folder, 'index.ts'), "throw Error('Rendering code should stay out of discovery')")
    const entries = await discover(temp.path)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].id, 'test-arc')
    assert.equal(entries[0].path, '/vfx/test-arc')
    assert.equal(entries[0].name, 'Lightning Arc')
  } finally {
    temp.remove()
  }
})
test('every effect has an English, direct, agent-readable detail page', async () => {
  const home = await read('index.html')
  assert.ok(home.includes('<base href="' + prefix + '">'))
  assert.ok(home.includes('href="/design.css"'))
  assert.ok(home.includes('src="/library.js"'))
  assert.doesNotMatch(home, /(?:src|href)="\/(?:renderer\.js|chunks\/|effects\/)/)
  assert.ok(!home.includes('"parameters":'))
  assert.equal((await readdir(join(dist, 'vfx'))).length, model.length)
  const catalog = JSON.parse(home.match(/<script id="catalog" type="application\/json">(.+?)<\/script>/)[1])
  assert.equal(catalog.length, model.length)
  assert.deepEqual(
    catalog.map(d => d.slug),
    model.map(d => d.slug),
  )
  for (const d of catalog) {
    const page = await read(d.path.slice(1) + '.html')
    assert.ok(page.includes('href="' + origin + d.path + '"'))
    const text = page.match(/<noscript>([\s\S]+?)<\/noscript>/)[1]
    assert.ok(text.includes(d.name))
    assert.ok(text.includes(d.cover))
    const { parameters = [] } = await import('./effects/' + d.slug + '/index.ts')
    for (const p of parameters) assert.ok(text.includes('(' + p.id + ')'))
    assert.ok(home.includes('href="' + d.path + '"'))
  }
})
test('each effect is a separate browser entry sharing the renderer on demand', async () => {
  const entries = await readdir(join(dist, 'effects'))
  assert.deepEqual(entries.sort(), model.map(d => d.slug + '.js').sort())
  const renderer = await read('renderer.js')
  assert.ok(!renderer.includes('/effects/'))
  for (const { slug } of model) {
    const script = await read('effects/' + slug + '.js')
    assert.ok(script.length > 0)
    assert.doesNotMatch(script, /from\s*["']\.\/[a-z0-9-]+\.js["']/)
  }
})
test('media paths stay inside the release and contain no arbitrary keys', async () => {
  for (const [key, { sha256, bytes }] of Object.entries(files)) {
    assert.match(key, /^(covers|fx|frontier|live|motion|world)\/[a-zA-Z0-9_./-]+$/)
    assert.ok(!key.includes('..'))
    assert.match(sha256, /^[a-f0-9]{64}$/)
    assert.ok(Number.isInteger(bytes) && bytes > 0)
    assert.equal(objectKey(key), 'vfx/' + sha256 + '/' + key)
  }
  const deny = {
    get() {
      assert.fail('unexpected storage access')
    },
    head() {
      assert.fail('unexpected storage access')
    },
  }
  for (const path of [
    '/secrets',
    '/vfx/unknown',
    prefix + 'constructor',
    prefix + '../private',
    prefix + 'fx/unknown.png',
  ]) {
    assert.equal((await worker.fetch(new Request(origin + path), { MEDIA: deny })).status, 404)
  }
})
test('R2 preserves compressed bytes and supports GET, HEAD and revalidation', async () => {
  const name = 'motion/thunder.bin.gz'
  const url = origin + prefix + name
  const file = { size: files[name].bytes, body: new Uint8Array(files[name].bytes) }
  const get = async key => {
    assert.equal(key, objectKey(name))
    return file
  }
  const request = (options = {}, MEDIA = { get, head: get }) =>
    worker.fetch(new Request(url, options), { MEDIA })
  const r = await request()
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('Content-Encoding'), null)
  assert.match(r.headers.get('Cache-Control'), /immutable/)
  assert.equal((await r.arrayBuffer()).byteLength, file.size)
  assert.equal((await request({ method: 'HEAD' })).body, null)
  assert.equal((await request({ headers: { 'If-None-Match': r.headers.get('ETag') } })).status, 304)
  assert.equal((await request({ method: 'PUT' })).status, 405)
  assert.equal((await request({}, { get: async () => null })).status, 503)
  assert.equal((await request({}, { get: async () => ({ size: 3 }) })).status, 503)
})
test('setup stops on an unexpected account or a conflicting custom domain', async () => {
  const api = (id, service) => async path =>
    Response.json({
      success: true,
      result: path.includes('/r2/')
        ? { name: 'threert-apps' }
        : path.startsWith('zones?')
          ? [{ name: 'threert.dev', account: { id }, status: 'active' }]
          : [{ hostname: 'vfx.threert.dev', service }],
    })
  await checkAccount(api(config.account_id, config.name))
  await assert.rejects(
    checkAccount(async () => Response.json({ success: true, result: { name: 'unrelated' } }), false),
    /Unexpected bucket/,
  )
  await assert.rejects(checkAccount(api('different', config.name)), /zone/)
  await assert.rejects(checkAccount(api(config.account_id, 'unrelated')), /different Worker/)
})
test('deployment checks never upload and reject missing or damaged R2 objects', async () => {
  await assert.rejects(
    syncMedia(async (_path, options) => {
      assert.equal(options, undefined)
      return new Response(null, { status: 404 })
    }),
    /Missing R2/,
  )
  await assert.rejects(
    syncMedia(async () => new Response('corrupt')),
    /Content mismatch/,
  )
})
