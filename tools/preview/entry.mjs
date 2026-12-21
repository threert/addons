import * as subject from 'preview-source'
import { previewEffect } from './effect.ts'

export async function run({ layers, still, copies = [1], side = false }) {
  const effects = Object.values(subject).filter(
    x => Array.isArray(x?.order) && typeof x.duration === 'number',
  )
  const effect = Reflect.get(subject, 'default') ?? (effects.length === 1 ? effects[0] : null)
  if (!effect) throw Error('Export one effect or select it with a default export')
  const frames = Math.ceil((Number.isFinite(effect.duration) ? effect.duration : 3) * 60)
  const steps = Array.from({ length: 6 }, (_, i) => Math.floor(((frames - 1) * i) / 5))
  let png
  const profiles = []
  let first
  for (const count of copies) {
    const data = await previewEffect(
      effect,
      {
        width: 1920,
        side: 1080,
        extent: Reflect.get(subject, 'previewExtent') ?? 3.6,
        glow: 0.42,
        exposure: 1.12,
        quality: 0,
        steps: still ? [Math.floor(frames * 0.4)] : steps,
        layers,
        copies: count,
        orbit: side ? 0.67 : 0,
        pipeline: Reflect.get(subject, 'previewPipeline') === true,
      },
      still && !first
        ? (_, image) => {
            png = image
          }
        : undefined,
    )
    first ??= data
    profiles.push(data.stats)
  }
  return { ...first, png, profiles }
}
