import { Group, type Scene } from 'three/webgpu'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import type { Preset } from '../../tests/fixtures/presets/types.ts'

export const modes = ['raw', 'native', 'batch'] as const
export type Mode = (typeof modes)[number]

export function grid(count: number, aspect: number) {
  const cols = Math.min(count, Math.ceil(Math.sqrt(count * aspect)))
  const height = Math.ceil(count / cols)
  const rows = Array.from({ length: count }, (_, i) => ({
    seed: 73 + i,
    x: 2 * (i % cols) - (cols - 1),
    y: height - 1 - 2 * Math.floor(i / cols),
    time: 0,
    dt: 0,
  }))
  return { rows, extent: Math.max(height, cols / aspect) }
}

export async function launch(
  mode: Mode,
  scene: Scene,
  preset: Preset,
  rows: ReturnType<typeof grid>['rows'],
) {
  const { params, duration, create, createBatch } = preset
  if (mode === 'raw') {
    const copies: ReturnType<Preset['create']>[] = []
    const root = new Group()
    scene.add(root)
    function dispose() {
      root.removeFromParent()
      for (const copy of copies) copy.dispose()
    }
    try {
      for (const { seed, x, y } of rows) {
        const copy = create({ seed, params })
        copies.push(copy)
        const anchor = new Group()
        anchor.position.set(x, y, 0)
        root.add(anchor.add(copy.object))
        copy.update({ time: 0, dt: 0 })
      }
      return {
        update(time: number, dt: number) {
          const frame = { time, dt }
          for (const copy of copies) copy.update(frame)
        },
        dispose,
      }
    } catch (error) {
      dispose()
      throw error
    }
  }

  const effect = defineEffect({
    duration,
    params,
    create:
      mode === 'native'
        ? create
        : () => {
            if (!createBatch) throw Error('Missing batch factory for ' + preset.id)
            const batch = createBatch(rows.length, params)
            return {
              object: batch.object,
              update({ time, dt }) {
                for (const row of rows) {
                  row.time = time
                  row.dt = dt
                }
                batch.update(rows)
              },
              dispose: () => batch.dispose(),
            }
          },
  })
  const player = await createEffectPlayer(effect, { scene, maxPlays: mode === 'native' ? rows.length : 1 })
  try {
    if (mode === 'native') {
      for (const { seed, x, y } of rows) player.play({ seed, origin: [x, y, 0] })
    } else player.play()
  } catch (error) {
    await player.dispose()
    throw error
  }
  return { update: (_time: number, dt: number) => player.update(dt), dispose: () => player.dispose() }
}
