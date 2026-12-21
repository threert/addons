import { defineEffect } from '@threert/vfx/webgpu'
import * as subject from 'preview-source'
import { previewEffect } from './effect.ts'

export async function run({ layers, preset, still }) {
  const effects = Object.values(subject).filter(
    x => Array.isArray(x?.order) && typeof x.duration === 'number',
  )
  const source = preset && Reflect.get(subject, 'presets')?.find(item => item.id === preset)
  if (preset && !source) throw Error('Unknown preset ' + preset)
  const effect = source
    ? defineEffect(source)
    : (Reflect.get(subject, 'default') ?? (effects.length === 1 ? effects[0] : null))
  if (!effect) throw Error('Export one effect or select it with a default export')
  const frames = Math.ceil((Number.isFinite(effect.duration) ? effect.duration : 3) * 60)
  const steps = Array.from({ length: 6 }, (_, i) => Math.floor(((frames - 1) * i) / 5))
  let png
  const data = await previewEffect(
    effect,
    {
      width: 1920,
      side: 1080,
      extent: preset ? 1.1 : 3.6,
      glow: 0.42,
      exposure: 1.12,
      quality: 0,
      steps: still ? [Math.floor(frames * 0.4)] : steps,
      layers,
    },
    still
      ? (_, image) => {
          png = image
        }
      : undefined,
  )
  return { ...data, png }
}
