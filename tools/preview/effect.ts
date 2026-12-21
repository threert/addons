import type { Object3D } from 'three/webgpu'
import { createEffectPlayer, type AuthoredEffect, type LayerFrame } from '@threert/vfx/webgpu'
import { preview, type Settings } from './browser.ts'
import type { ByLayer } from './measure.ts'

// Wrap only the preview's native callbacks. The authored plans remain immutable.
function observe(effect: AuthoredEffect, layers: ByLayer): AuthoredEffect {
  const order = effect.order.map(plan => {
    const { layer, id } = plan
    layers.set(id, { draws: 0, triangles: 0 })
    if (layer.kind !== 'native') return plan
    const sample = layers.get(id)!
    sample.updateMs = 0
    return {
      ...plan,
      layer: {
        ...layer,
        create(...args: Parameters<typeof layer.create>) {
          const instance = layer.create(...args)
          return {
            object: instance.object,
            dispose: () => instance.dispose(),
            update(frame: LayerFrame) {
              const start = performance.now()
              instance.update?.(frame)
              sample.updateMs = (sample.updateMs ?? 0) + performance.now() - start
            },
          }
        },
      },
    }
  })
  return { ...effect, order }
}

export function previewEffect(
  effect: AuthoredEffect,
  settings: Settings,
  capture?: (frame: number, data: string) => Promise<void>,
) {
  return preview(
    settings,
    Number.isFinite(effect.duration) ? effect.duration : 3,
    async ({ scene, renderer, camera, target, seed, pipeline }, layers) => {
      // Preview the full authored timeline without waiting for an external resume.
      const continuous = effect.holdAt === undefined ? effect : { ...effect, holdAt: undefined }
      const player = await createEffectPlayer(layers ? observe(continuous, layers) : continuous, {
        scene,
        renderer,
        camera,
        pipeline,
        maxPlays: settings.copies ?? 1,
        targets: [target],
      })
      try {
        const roots = layers ? new Map<Object3D, string>() : undefined
        for (let index = 0; index < (settings.copies ?? 1); index++) {
          const handle = player.play({ seed: seed + index })
          if (roots) for (const { id } of effect.order) roots.set(handle.layer(id), id)
        }
        if (effect.simulation && layers && roots) {
          layers.set('@simulation', { draws: 0, triangles: 0 })
          roots.set(player.root, '@simulation')
        }
        return {
          roots,
          update: (_time, dt) => player.update(dt),
          dispose: () => player.dispose(),
        }
      } catch (error) {
        await player.dispose()
        throw error
      }
    },
    capture,
  )
}
