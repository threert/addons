import type { AuthoredEffect } from '@threert/vfx/webgpu'
import { previewEffect } from '../preview/effect.ts'

const tile = 384,
  columns = 6,
  frames = 24
const canvas = (width: number, height: number) => {
  const element = document.createElement('canvas')
  element.width = width
  element.height = height
  const ctx = element.getContext('2d')
  if (!ctx) throw Error('Canvas required')
  return ctx
}
type Item = {
  effect: AuthoredEffect
  family: string
  source: `library/vfx/${string}.ts`
  tags: readonly string[]
  extent: number
  pipeline?: boolean
  batch?: boolean
}
// Include only effects that passed the in-scene review in library/vfx.
const items: readonly Item[] = []

async function capture(item: Item, side: boolean, index: CanvasRenderingContext2D, slot: number) {
  const { effect, extent, pipeline } = item
  const steps = Array.from({ length: frames }, (_, i) =>
    Math.floor(((i + 0.5) * effect.duration * 60) / frames),
  )
  const atlas = canvas(tile * columns, tile * (frames / columns))
  let best = 0,
    hero = 0
  const settings = {
    width: tile,
    side: tile,
    extent,
    glow: 0.42,
    exposure: 1.12,
    quality: 0,
    steps,
    profile: !side,
    orbit: side ? 0.67 : 0,
    pipeline,
  }
  const result = await previewEffect(effect, settings, async (frame, src) => {
    const i = steps.indexOf(frame)
    const image = new Image()
    image.src = src
    await image.decode()
    const x = (i % columns) * tile,
      y = Math.floor(i / columns) * tile
    atlas.drawImage(image, x, y)
    if (side) return
    // Favor frames with a broad legible silhouette over a single saturated flash.
    const data = atlas.getImageData(x, y, tile, tile).data
    let score = 0
    for (let j = 0; j < data.length; j += 52) {
      const light = Math.max(data[j], data[j + 1], data[j + 2])
      if (light > 85) score += Math.min(light - 85, 75)
    }
    score *= 1 - 0.42 * Math.abs(i / frames - 0.4)
    if (score > best) {
      best = score
      hero = i
    }
  })
  if (!side) {
    if (!best || !result.stats) throw Error('No visible frame for ' + effect.id)
    const left = 24 + (slot % 5) * 280,
      top = 105 + Math.floor(slot / 5) * 314
    index.drawImage(
      atlas.canvas,
      (hero % columns) * tile,
      Math.floor(hero / columns) * tile,
      tile,
      tile,
      left,
      top,
      269,
      269,
    )
    index.fillStyle = '#d9e4f0'
    index.font = '600 18px system-ui'
    index.fillText(effect.id, left + 1, top + 294)
    index.fillStyle = '#86a3ba'
    index.font = '14px monospace'
    const draws = result.stats.draws.peak === 1 ? '1 draw' : result.stats.draws.peak + ' draws'
    index.fillText(draws, left + 267 - index.measureText(draws).width, top + 294)
  }
  return {
    image: atlas.canvas.toDataURL('image/webp', 0.9),
    hero,
    stats: result.stats,
    adapter: result.adapter,
    vendor: result.vendor,
  }
}

export async function run() {
  const index = canvas(1436, 110 + Math.max(1, Math.ceil(items.length / 5)) * 314)
  index.fillStyle = '#0a101a'
  index.fillRect(0, 0, index.canvas.width, index.canvas.height)
  index.fillStyle = '#e0eef8'
  index.font = '600 34px system-ui'
  index.fillText('ThreeRT   /   Effects', 24, 63)
  index.fillStyle = '#8cabbc'
  index.font = '16px monospace'
  if (items.length) {
    index.fillText(items.length + ' EFFECTS     /     PEAK DRAWS     /     WEBGPU', 965, 61)
  } else {
    index.font = '24px system-ui'
    index.fillText('No published effects yet', 24, 213)
  }
  const cards = []
  for (const [slot, item] of items.entries()) {
    const { source, effect, family, tags, batch } = item
    const main = await capture(item, false, index, slot)
    const side = await capture(item, true, index, slot)
    cards.push({
      id: effect.id,
      duration: effect.duration,
      params: effect.params ?? {},
      source,
      family,
      tags,
      batch,
      main: main.image,
      side: side.image,
      hero: main.hero,
      stats: main.stats,
      adapter: main.adapter,
      vendor: main.vendor,
    })
  }
  return { cards, columns, frames, tile, sheet: index.canvas.toDataURL('image/png') }
}
