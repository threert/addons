import { readFileSync, readdirSync } from 'node:fs'

const read = url => JSON.parse(readFileSync(url, 'utf8'))
export function files() {
  const document = read(new URL('Shared.library.json', import.meta.url))
  const beacon = read(new URL('Beacon.material.json', import.meta.url))
  const folder = new URL('assets/', import.meta.url)
  const suffix = '.material-asset.json'
  const materialAssets = Object.fromEntries(
    readdirSync(folder)
      .filter(name => name.endsWith(suffix))
      .map(name => [name.slice(0, -suffix.length), read(new URL(name, folder))]),
  )
  return { document: { ...document, materialAssets }, beacon }
}
