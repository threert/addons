import * as T from 'three/webgpu'
import type { EffectDefinition, Vec3 } from '../../src/index.ts'
import { VfxRuntime, type MaterialProgram } from '@threert/vfx/webgpu'
import { particle } from '../execution/fixture.ts'
import { check } from '../gpu-pool/audit.ts'

/** An unbound red sprite shares the play clock with a green spline follower.
 * Moving the spline must leave the red launch record intact. Losing the
 * binding with a kill policy must still retire both layers together. */
function source(): EffectDefinition {
  const sprite = (gain: number) => {
    const settings = particle()
    settings.space = 'local'
    settings.startSize = 0.25
    settings.output = { shape: { kind: 'sprite' }, material: 'frost', bindings: { gain } }
    return settings
  }
  const anchor = (x: number) => ({ binding: 'hand', offset: [x, 0, 0] as Vec3 })
  return {
    id: 'Anchored',
    bindings: { hand: { type: 'point3', space: 'world', missing: 'kill' } },
    paths: {
      route: {
        kind: 'spline',
        from: anchor(-0.2),
        segments: [{ kind: 'bezier', controls: [anchor(-0.1), anchor(0.1)], to: anchor(0.2) }],
      },
    },
    layers: {
      fixed: { type: 'emitter', settings: sprite(1) },
      follower: {
        type: 'emitter',
        settings: sprite(0),
        simulation: { path: { id: 'route', mode: 'fixed', from: 0.5 } },
      },
    },
    timeline: {
      red: { kind: 'burst', layer: 'fixed', count: 1 },
      green: { kind: 'burst', layer: 'follower', count: 1 },
    },
  }
}

export async function anchored(
  renderer: T.WebGPURenderer,
  camera: T.Camera,
  target: T.RenderTarget,
  material: MaterialProgram,
) {
  async function exercise(batching: boolean) {
    const runtime = new VfxRuntime(renderer, {
      maxPlays: 2,
      pool: { mode: 'auto', batching, concurrency: { expectedPlays: 2 } },
    })
    const scene = new T.Scene()
    scene.add(runtime.root)
    try {
      const doc = source()
      await runtime.replace([doc], { programs: [material], camera, targets: [target] })
      let left: Vec3 | null = [-0.5, 0.5, 0]
      runtime.play(doc.id, { origin: [-0.5, -0.5, 0], bindings: { hand: () => left } })
      runtime.play(doc.id, { origin: [0.5, -0.5, 0], bindings: { hand: [0.5, 0.5, 0] } })
      async function frame(dt: number) {
        const stats = runtime.update(dt, { sortCamera: camera }).stateless
        check(
          stats?.entries.length === (left ? 2 : 1) && stats.entries.every(e => e.layer === 'fixed'),
          'only independent sprites can be stateless',
        )
        renderer.setRenderTarget(target)
        renderer.render(scene, camera)
        const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 64)
        let red = 0,
          green = 0,
          gx = 0
        for (let i = 0; i < data.length; i += 4) {
          red += data[i]
          green += data[i + 1]
          gx += ((i / 4) % 64) * data[i + 1]
        }
        check(red > 0 && green > 0, 'missing anchored or independent output')
        return {
          pixels: Array.from(data),
          red,
          green,
          center: gx / green,
          bytes: stats.uploadedBytes,
          calls: stats.calls,
        }
      }
      const before = await frame(0.125)
      left = [0, 0.5, 0]
      const moved = await frame(0)
      check(moved.bytes === 0 && moved.red === before.red, 'moving a sibling rewrote the independent sprite')
      check(moved.center > before.center + 6, 'the bound path did not move on a paused frame')
      left = null
      const killed = await frame(0)
      check(
        killed.red * 2 === moved.red && killed.green * 2 === moved.green,
        'binding loss did not retire the full play',
      )
      return [before, moved, killed]
    } finally {
      await runtime.dispose()
    }
  }
  const merged = await exercise(true)
  const separate = await exercise(false)
  check(merged[0].calls === 1 && separate[0].calls === 2, 'independent layer failed to batch')
  for (const [i, frame] of merged.entries())
    check(
      frame.pixels.every((v, k) => v === separate[i].pixels[k]),
      'batching changed a pixel in a bound play',
    )
  return {
    calls: merged[0].calls,
    separate: separate[0].calls,
    reuploaded: merged[1].bytes,
    pixels: merged.length * 64 * 64,
  }
}
