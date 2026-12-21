import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { files, prefix } from './media.mjs'
import { model } from './model.mjs'

const origin = process.argv[2] || 'https://vfx.threert.dev'
const sample = model[0]
const path = '/vfx/' + sample.name.toLowerCase().replaceAll(' ', '-')
const cover = 'covers/' + sample.id + '.webp'
async function get(page) {
  const r = await fetch(origin + page, { redirect: 'error', signal: AbortSignal.timeout(15000) })
  assert.equal(r.status, 200, page)
  return r
}
async function smoke() {
  const home = await (await get('/')).text()
  assert.ok(home.includes('<base href="' + prefix + '">'))
  const html = await (await get(path)).text()
  assert.ok(html.includes('<title>' + sample.name + ' | ThreeRT VFX</title>'))
  assert.ok(html.includes(prefix + cover))
  const image = await get(prefix + cover)
  assert.equal(image.headers.get('Content-Type'), 'image/webp')
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await image.arrayBuffer()))
      .digest('hex'),
    files[cover].sha256,
  )
  for (const name of ['/design.css', '/renderer.js', '/library.js']) {
    const response = await get(name)
    assert.match(response.headers.get('Content-Type'), name.endsWith('.css') ? /css/ : /javascript/)
    await response.body.cancel()
  }
}
for (let attempt = 0; ; attempt++) {
  try {
    await smoke()
    console.log('Verified ' + origin + ' at ' + prefix)
    break
  } catch (error) {
    if (attempt >= 11) throw error
    await delay(5000)
  }
}
