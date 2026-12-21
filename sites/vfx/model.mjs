import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import timing from './timing.json' with { type: 'json' }

const root = join(import.meta.dirname, 'effects')
export async function discover(folder = root) {
  const entries = []
  const ids = new Set()
  for (const dir of readdirSync(folder, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('.')) continue
    const slug = dir.name
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw Error('Invalid effect directory ' + slug)
    const { default: meta } = await import(pathToFileURL(join(folder, slug, 'meta.ts')).href)
    const {
      id = slug,
      name,
      scene,
      description,
      type,
      element,
      style,
      order = Number.MAX_SAFE_INTEGER,
    } = meta
    if (
      !name?.trim() ||
      !description?.trim() ||
      ![type, element, style].every(
        tags =>
          Array.isArray(tags) && tags.length && tags.every(tag => typeof tag === 'string' && tag.trim()),
      )
    )
      throw Error('Missing effect metadata in ' + slug)
    if (!Object.hasOwn(timing, scene)) throw Error('Unknown motion track in ' + slug)
    if (ids.has(id) || !/^[a-z0-9-]+$/.test(id)) throw Error('Invalid or duplicate effect ID ' + id)
    ids.add(id)
    entries.push({
      bind: 'Scene origin',
      words: '',
      ...meta,
      id,
      order,
      slug,
      path: '/vfx/' + slug,
      ...timing[scene],
    })
  }
  return entries.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug, 'en'))
}

export const model = await discover()
