import * as T from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { blendStates, type MaterialRenderState } from '../../src/index.ts'
import { VfxRuntime, type MaterialProgram } from '@threert/vfx/webgpu'
import { embers, ink } from '../stateless/fixture.ts'
import { particle } from '../execution/fixture.ts'
import { check } from '../gpu-pool/audit.ts'
import { anchored } from './anchored.ts'

const weighted = {
  color: { operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one' },
  alpha: blendStates.straight.alpha,
} as const

function surface(blend: MaterialRenderState['blend'], id = 'frost', alpha = 0.5): MaterialProgram {
  const base = ink().spec
  return {
    spec: { ...base, id, render: { ...base.render, blend } },
    create(ctx) {
      const material = new T.MeshBasicNodeMaterial()
      const red = ctx.inputs.gain as T.Node<'float'>
      material.toneMapped = false
      material.fragmentNode = vec4(red, float(1).sub(red), 0, alpha)
      return material
    },
  }
}

export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const renderer = new T.WebGPURenderer({ device, antialias: false })
  const target = new T.RenderTarget(64, 64)
  const errors: string[] = []
  device.onuncapturederror = e => errors.push(e.error.message)
  device.pushErrorScope('validation')
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  const scene = new T.Scene()
  function orient(z: number) {
    camera.position.z = z
    camera.lookAt(0, 0, 0)
  }

  async function exercise(batching: boolean, transparent: boolean, mixed: boolean, mixedAlpha = false) {
    orient(3)
    const runtime = new VfxRuntime(renderer, { maxPlays: 5, pool: { mode: 'auto', batching } })
    scene.add(runtime.root)
    const doc = embers(mixed ? 3 : 1, true)
    const layer = doc.layers!.fire
    check(layer.type === 'emitter', 'Missing emitter')
    if (mixed) {
      doc.timeline = { ...doc.timeline, extra: { kind: 'burst', layer: 'fire', count: 5 } }
      layer.settings.startSize = 0.23
    } else {
      layer.settings.motion = particle().motion
      layer.settings.startSize = 0.5
    }
    layer.settings.output = {
      material: 'frost',
      shape: { kind: 'sprite' },
      bindings: { gain: { param: 'power' } },
    }
    const pixels = async () => {
      renderer.info.reset()
      renderer.render(scene, camera)
      const calls = renderer.info.render.drawCalls
      const rgba = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 64)
      return { calls, rgba, center: Array.from(rgba.slice(4 * (32 * 64 + 32), 4 * (32 * 64 + 33))) }
    }
    try {
      const programs = [
        surface(transparent ? blendStates.straight : weighted, 'frost', mixedAlpha ? 0.25 : 0.5),
      ]
      if (mixedAlpha) {
        // Two coverage contributions followed by two sums would give 0.9375.
        // Per-play order instead alternates the equations and yields 0.875.
        programs.push(surface({ ...weighted, alpha: blendStates.additive.alpha }, 'glow', 0.25))
        layer.settings.outputs = { glow: { ...layer.settings.output, material: 'glow' } }
      }
      await runtime.replace([doc], { programs, camera, targets: [target] })
      const red = runtime.play(doc.id, { origin: [0, 0, 1], parameters: { power: 1 }, seed: 7 })
      runtime.play(doc.id, { origin: [0, 0, -1], parameters: { power: 0 }, seed: 9 })
      const frame = runtime.update(0.12, { budget: mixed ? 7 : 2, sortCamera: camera })
      const stats = frame.stateless
      check(stats && stats.particles === (mixed ? 7 : 2), 'Missing analytic particles')
      const first = await pixels()
      check(first.calls === stats.calls, 'Device draw count differs from the frame report')
      orient(-3)
      const next = runtime.update(0, { budget: mixed ? 7 : 2, sortCamera: camera })
      check(next.stateless?.uploadedBytes === 0, 'Camera change rewrote immutable launch records')
      const second = await pixels()
      red.dispose()
      const remaining = await pixels()
      return { first, second, remaining, batched: stats.batching?.savedCalls ?? 0 }
    } finally {
      await runtime.dispose()
    }
  }

  try {
    await renderer.init()
    renderer.setClearColor(0, 0)
    renderer.setRenderTarget(target)
    const weightedFrame = await exercise(true, false, false)
    const sorted = await exercise(true, true, false)
    const incompatible = await exercise(true, false, false, true)
    const mixed = await exercise(true, false, true)
    const separate = await exercise(false, false, true)
    orient(3)
    const linked = await anchored(renderer, camera, target, surface(weighted))
    const rgba = mixed.first.rgba
    check(
      rgba.some(x => x > 0),
      'Mixed burst widths rendered an empty frame',
    )
    check(
      rgba.every((x, i) => Math.abs(x - separate.first.rgba[i]) <= 1),
      'Shared grants changed the selected particles',
    )
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(!errors.length, errors.join('\n'))
    return {
      adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
      linked,
      weighted: {
        calls: weightedFrame.first.calls,
        color: weightedFrame.first.center,
        remaining: weightedFrame.remaining.center,
      },
      transparent: { calls: sorted.first.calls, front: sorted.first.center, back: sorted.second.center },
      incompatible: { calls: incompatible.first.calls, color: incompatible.first.center },
      widths: { separate: separate.first.calls, shared: mixed.first.calls, saved: mixed.batched },
    }
  } finally {
    renderer.setRenderTarget(null)
    target.dispose()
    renderer.dispose()
    device.destroy()
  }
}
