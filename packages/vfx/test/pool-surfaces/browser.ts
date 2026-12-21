import * as T from 'three/webgpu'
import { VfxPlayer, type EffectDefinition, type SurfaceBindings } from '../../src/index.ts'
import { VfxRuntime } from '@threert/vfx/webgpu'
import { particle } from '../execution/fixture.ts'
import { check, near, read } from '../gpu-pool/audit.ts'
import { ink } from './fixture.ts'

const kinds = ['plane', 'sphere', 'box'] as const
const layout = { plane: 'plane', sphere: 'sphere', box: 'box' } as const

function source(): EffectDefinition {
  const layers: NonNullable<EffectDefinition['layers']> = {},
    timeline: NonNullable<EffectDefinition['timeline']> = {}
  for (const surface of kinds) {
    const settings = particle()
    settings.output = { shape: { kind: 'sprite' }, material: 'frost' }
    layers[surface] = {
      type: 'emitter',
      settings,
      simulation: {
        hz: 10,
        contact: {
          surface,
          response: surface === 'plane' ? 'slide' : surface === 'sphere' ? 'bounce' : 'rest',
          friction: 0.5,
          restitution: 0.5,
          continuous: true,
          maxSurfaceSpeed: 30,
        },
      },
    }
    timeline[surface] = { kind: 'burst', layer: surface, count: 3, start: 0.023 }
  }
  const dynamic = { kind: 'host', dynamic: true } as const
  return { id: 'Receivers', layers, timeline, surfaces: { plane: dynamic, sphere: dynamic, box: dynamic } }
}
function bindings(speed: number): SurfaceBindings {
  return {
    plane: t => ({ kind: 'plane', origin: [2 * t, speed * t - 1, 0] }),
    sphere: t => ({ kind: 'sdf', shape: 'sphere', center: [0, speed * t - 1.25, 0], radius: 0.25 }),
    box: t => ({ kind: 'sdf', shape: 'box', center: [0, speed * t - 1.25, 0], halfSize: [0.25, 0.25, 0.25] }),
  }
}

export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const errors: string[] = []
  device.onuncapturederror = e => errors.push(e.error.message)
  device.pushErrorScope('validation')
  const renderer = new T.WebGPURenderer({ device, antialias: false })
  const camera = new T.OrthographicCamera(-4, 4, 7, -1, 0.1, 10)
  camera.position.z = 3
  camera.lookAt(0, 0, 0)
  const target = new T.RenderTarget(96, 96)
  const scene = new T.Scene()
  const player = new VfxPlayer()
  const runtime = new VfxRuntime(renderer, { maxPlays: 2, pool: { mode: 'required' }, gpuSurfaces: layout })
  try {
    await renderer.init()
    renderer.setSize(96, 96, false)
    scene.add(runtime.root)
    const doc = source()
    await runtime.replace([doc], { programs: [ink()], camera, targets: [target] })
    const cases = [20, 10].map((speed, i) => {
      const options = { surfaces: bindings(speed), seed: i + 123 }
      return {
        actual: runtime.play(doc.id, options),
        reference: player.play(runtime.program(doc.id), options),
      }
    })
    let checked = 0,
      delta = 0
    const advance = (dt: number) => {
      runtime.update(dt)
      player.update(dt)
    }
    for (const dt of [0, 0.017, 0.006, 0.016, 0.061, 0.1, 0]) advance(dt)
    async function compare() {
      for (const { actual, reference } of cases) {
        for (const layer of kinds) {
          const pool = runtime.pool(actual, layer)
          check(pool, 'Expected a device pool for ' + layer)
          const rows = await read(device, pool, 3)
          const { bursts, simulation } = reference.frame
          const launch = bursts.find(x => x.layer === layer)
          check(launch && simulation, 'Missing reference launch')
          for (let i = 0; i < 3; i++) {
            const p = simulation.particle(launch, i)
            check(p?.normal, 'Missing impact on ' + layer)
            const base = (i * pool.layout.stride) / 4
            for (const [offset, want] of [
              [0, p.position],
              [4, p.velocity],
              [12, p.normal],
            ] as const) {
              for (let k = 0; k < 3; k++) {
                const value = rows[base + offset + k]
                delta = Math.max(delta, Math.abs(value - want[k]))
                check(
                  Math.abs(value - want[k]) <= 2e-5,
                  JSON.stringify({
                    layer,
                    i,
                    offset,
                    k,
                    value,
                    want,
                    time: reference.frame.time,
                    position: rows.slice(0, 7),
                    ref: p,
                  }),
                )
                checked++
              }
            }
          }
        }
      }
    }
    await compare()
    advance(0.1)
    await compare()
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    const rgba = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 96, 96)
    let lit = 0
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 0) lit++
    check(lit > 0, 'No receiver particles visible')
    renderer.setRenderTarget(null)
    for (const { actual, reference } of cases) {
      actual.dispose()
      reference.dispose()
    }
    const replacement = runtime.play(doc.id, { surfaces: bindings(0) })
    runtime.update(0.2)
    for (const name of kinds) {
      const pool = runtime.pool(replacement, name)
      check(pool, 'Missing recycled slot')
      const rows = await read(device, pool, 3)
      near(rows[1], 0)
      near(rows[5], 0)
    }
    replacement.dispose()
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(!errors.length, errors.join('\n'))
    return {
      adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
      checked,
      delta,
      lit,
    }
  } finally {
    player.dispose()
    await runtime.dispose()
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
