import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runBrowser } from './browser.ts'

export function writeGallery({ sheet, ...data }, output) {
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
  const sources = {}
  function include(path) {
    if (!/^library\/vfx\/(?:[\w-]+\/)*[\w-]+\.ts$/.test(path))
      throw Error('Gallery sources must be under library/vfx/ ' + path)
    if (Object.hasOwn(sources, path)) return
    const code = read('../' + path)
    const deps = [...code.matchAll(/from ['"]\.\/([\w-]+\.ts)['"]/g)].map(
      m => path.slice(0, path.lastIndexOf('/') + 1) + m[1],
    )
    sources[path] = { code, deps }
    for (const dep of deps) include(dep)
  }
  for (const entry of data.cards) include(entry.source)
  const payload = JSON.stringify({ ...data, sources }).replaceAll('<', '\\u003c')
  const html = read('./gallery/view.html')
    .replace('/* STYLE */', () => read('./gallery/view.css'))
    .replace('/* ASSETS */', () => payload)
    .replace('/* SCRIPT */', () => read('./gallery/view.mjs'))
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'index.html'), html)
  writeFileSync(join(output, 'sheet.png'), Buffer.from(sheet.split(',')[1], 'base64'))
  console.log(data.cards.length + ' entries saved to ' + output)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { data } = await runBrowser(new URL('./gallery/capture.ts', import.meta.url))
  writeGallery(data, resolve(process.argv[2] ?? '.cache/gallery'))
}
