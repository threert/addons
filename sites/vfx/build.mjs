import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, transform } from 'esbuild'
import { model, scenes } from './model.mjs'
import { files, prefix, revision } from './media.mjs'
import metrics from './metrics.json' with { type: 'json' }
import timing from './timing.json' with { type: 'json' }

const dir = import.meta.dirname
const dist = join(dir, 'dist')
const read = name => readFileSync(join(dir, name), 'utf8')
const write = (name, body) => writeFileSync(join(dist, name), body)
mkdirSync(join(dist, 'vfx'), { recursive: true })
if (createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16) !== revision)
  throw Error('Media revision does not match the manifest')
const paths = new Set()
const data = model.map(effect => {
  const { id, name, scene, description, parameters = [] } = effect
  const { bind, words } = effect.original ? effect : scenes[scene]
  const { duration, release } = timing[scene]
  const path = '/vfx/' + name.toLowerCase().replaceAll(' ', '-')
  const cover = 'covers/' + id + '.webp'
  if (
    !description?.trim() ||
    !/^\/vfx\/[a-z0-9-]+$/.test(path) ||
    paths.has(path) ||
    (!metrics[id] && !effect.original)
  )
    throw Error('Invalid effect ' + id)
  paths.add(path)
  for (const file of [
    cover,
    'motion/' + scene + '.json',
    'motion/' + scene + '.marks.gz',
    'motion/' + scene + '.bin.gz',
  ])
    if (!files[file]) throw Error('Missing ' + file)
  const seen = new Set()
  for (const p of parameters) {
    if (effect.original && !p.live && !(p.previewAt >= 0 && p.previewAt < duration))
      throw Error('Missing preview time for ' + id + ' ' + p.id)
    if (seen.has(p.id) || !p.id || !p.label || !(p.min <= p.value && p.value <= p.max && p.step > 0))
      throw Error('Bad parameter in ' + id + ' ' + JSON.stringify(p))
    seen.add(p.id)
  }
  return {
    ...effect,
    parameters,
    path,
    bind,
    words,
    duration,
    release,
    cover: prefix + cover,
    ...metrics[id],
  }
})
const html = read('view.html')
  .replace('<base href="/">', '<base href="' + prefix + '">')
  .replace('/*DATA*/', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
const escapeHTML = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
function page(title, path, description, body) {
  const meta =
    '<title>' +
    escapeHTML(title) +
    '</title><link rel="canonical" href="https://vfx.threert.dev' +
    path +
    '"><meta name="description" content="' +
    escapeHTML(description) +
    '">'
  return html
    .replace('<title>ThreeRT VFX</title>', () => meta)
    .replace('<main id="main"></main>', () => '<main id="main"><noscript>' + body + '</noscript></main>')
}
const gallery = page(
  'ThreeRT VFX',
  '/',
  'Explore interactive WebGPU effects and tune their parameters.',
  data.map(d => '<p><a href="' + d.path + '">' + escapeHTML(d.name) + '</a></p>').join(''),
)
write('index.html', gallery)
write('vfx.html', gallery)
for (const d of data) {
  const rows = d.parameters
    .map(
      p =>
        '<li>' +
        escapeHTML(p.label) +
        ' (' +
        escapeHTML(p.id) +
        ') from ' +
        p.min +
        ' to ' +
        p.max +
        ', default ' +
        p.value +
        escapeHTML(p.unit ?? '') +
        '</li>',
    )
    .join('')
  const body =
    '<article><h1>' +
    escapeHTML(d.name) +
    '</h1><p>' +
    escapeHTML(d.description) +
    '</p><p>' +
    d.duration +
    ' seconds, release at ' +
    d.release +
    ' seconds. ' +
    escapeHTML(d.bind) +
    '.</p><img alt="" src="' +
    d.cover +
    '">' +
    (rows ? '<h2>Parameters</h2><ul>' + rows + '</ul>' : '') +
    '<p>Please acknowledge ThreeRT in the project credits.</p></article>'
  write(d.path.slice(1) + '.html', page(d.name + ' | ThreeRT VFX', d.path, d.description, body))
}
write('design.css', (await transform(read('design.css'), { loader: 'css', minify: true })).code)
write(
  'library.js',
  (
    await transform(read('gallery.js') + '\n' + read('controls.js'), {
      target: 'es2023',
      minifyWhitespace: true,
    })
  ).code,
)
await build({
  entryPoints: [join(dir, 'renderer.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'VfxStage',
  minify: true,
  target: 'es2023',
  platform: 'browser',
  outfile: join(dist, 'renderer.js'),
})
write(
  '_headers',
  '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Cache-Control: public, max-age=0, must-revalidate\n',
)
console.log(data.length + ' effects, ' + Object.keys(files).length + ' media objects, revision ' + revision)
