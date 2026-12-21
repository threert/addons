import * as subject from 'preview-source'
import { previewEffect } from './effect.ts'

export function run({ layers }) {
  const effects = Object.values(subject).filter(x => Array.isArray(x?.order) && Number.isFinite(x.duration))
  const effect = Reflect.get(subject, 'default') ?? (effects.length === 1 ? effects[0] : null)
  if (!effect) throw Error('Export one effect or select it with a default export')
  const frames = Math.ceil(effect.duration * 60)
  const steps = Array.from({ length: 6 }, (_, i) => Math.floor(((frames - 1) * i) / 5))
  return previewEffect(effect, {
    width: 1920,
    side: 1080,
    extent: 3.6,
    glow: 0.42,
    exposure: 1.12,
    quality: 0,
    steps,
    layers,
  })
}
