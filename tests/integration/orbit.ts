import { createEffectPlayer } from '@threert/vfx/webgpu'
import { OrthographicCamera, RenderTarget, Scene, WebGPURenderer } from 'three/webgpu'
import { orbit } from '../../examples/orbit/orbit.ts'

const side = 256

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

// Read linear RGBA directly. The shader palette lets us isolate the ribbon, the burst and both meshes.
function coverage(pixels: Uint8Array) {
  let blue = 0,
    gold = 0,
    green = 0,
    pink = 0,
    x = 0,
    y = 0
  for (let i = 0; i < side * side; i++) {
    const r = pixels[4 * i],
      g = pixels[4 * i + 1],
      b = pixels[4 * i + 2]
    const u = (2 * ((i % side) + 0.5)) / side - 1
    const v = 1 - (2 * (Math.floor(i / side) + 0.5)) / side
    if (b > 100 && b > 2 * r && b > g) blue++
    if (r > 110 && r > 2 * b && u * u + v * v < 0.1) gold++
    if (g > 90 && g > r + 30 && g > b + 20) green++
    if (r > 150 && g < 65 && b > 74 && r > b) {
      pink++
      x += u
      y += v
    }
  }
  return { blue, gold, green, pink, x: x / (pink || 1), y: y / (pink || 1) }
}

function checkTip(frame: ReturnType<typeof coverage>, seconds: number) {
  const angle = Math.PI * seconds
  const distance = Math.hypot(frame.x - 0.78 * Math.cos(angle), frame.y - 0.78 * Math.sin(angle))
  check(
    frame.pink > 24 && distance < 0.12,
    'Expected a local flare at the moving tip at ' + seconds + ' s, got ' + JSON.stringify(frame),
  )
}

export async function run() {
  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 10)
  camera.position.z = 3
  const target = new RenderTarget(side, side)
  const renderer = new WebGPURenderer({ antialias: false, alpha: false })
  renderer.setSize(side, side, false)
  renderer.setClearColor(0, 1)

  async function draw() {
    renderer.info.reset()
    renderer.setRenderTarget(target)
    try {
      renderer.render(scene, camera)
    } finally {
      renderer.setRenderTarget(null)
    }
    const { drawCalls, triangles } = renderer.info.render
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, side, side)
    check(pixels instanceof Uint8Array && pixels.length === side * side * 4, 'Expected RGBA8')
    return { pixels, stats: { drawCalls, triangles, ...coverage(pixels) } }
  }

  async function cycle(probe = false) {
    const player = await createEffectPlayer(orbit, { scene, camera, renderer, maxPlays: 2 })
    try {
      if (probe) {
        renderer.setRenderTarget(target)
        try {
          await player.warmup({ seed: 73 })
          const report = await player.profile({ seed: 73, stages: true })
          const stage = report.stages?.render
          check(stage && stage.draws.peak === report.draws.peak, 'Missing render stage')
          check(report.stages?.update?.gpuMs === null, 'CPU-only update reported GPU passes')
          if (report.gpuMs) {
            check(stage.gpuMs && stage.gpuMs.peak > 0, 'Missing Three.js GPU timer samples')
          }
          check(
            report.frames === 120 && report.draws.peak >= 4 && report.triangles.peak >= 7 * 56 * 8 * 2,
            'Missing profile samples',
          )
          check(player.active === 0, 'Probe kept an active play')
          check((await draw()).stats.drawCalls === 0, 'Probe left stale draws')
        } finally {
          renderer.setRenderTarget(null)
        }
      }
      player.play({ seed: 73, origin: [0, 0, 0] })
      // Exactly representable steps also give the trail a history between readbacks.
      let tick = 0
      async function at(next: number) {
        while (tick < next) {
          player.update(1 / 32)
          tick++
        }
        return draw()
      }
      const before = (await at(8)).stats
      check(before.blue > 1000 && before.gold > 100, 'Expected the enamel vanes and the solar disc')
      check(before.green > 12 && before.pink === 0, 'Expected a wake before any flare signal')
      const north = await at(18)
      const { drawCalls, triangles } = north.stats
      check(drawCalls >= 4 && drawCalls < 7, 'Expected two mesh draws, a ribbon and the sprite batch')
      check(triangles >= 7 * 56 * 8 * 2, 'Missing vane instances')
      checkTip(north.stats, 18 / 32)
      const west = (await at(26)).stats
      checkTip(west, 26 / 32)
      check((await at(35)).stats.pink === 0, 'Expired burst stayed visible')
      const south = (await at(50)).stats
      checkTip(south, 50 / 32)
      return { before, north, west, south }
    } finally {
      await player.dispose()
      check(scene.children.length === 0, 'Disposal left a player in the scene')
      const empty = await draw()
      check(
        empty.stats.drawCalls === 0 && empty.pixels.every((v, i) => i % 4 === 3 || v === 0),
        'Stale image after disposal',
      )
    }
  }

  try {
    await renderer.init()
    const { backend } = renderer
    check('device' in backend && backend.device instanceof GPUDevice, 'WebGPU required')
    const { device } = backend
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
    check(isFallbackAdapter === false, 'Hardware adapter required')
    device.onuncapturederror = e => console.error(e.error.message)
    const first = await cycle()
    const again = await cycle(true)
    check(
      again.north.pixels.every((v, i) => v === first.north.pixels[i]),
      'Seeded replay differed after cleanup',
    )
    await device.queue.onSubmittedWorkDone()
    return {
      vendor,
      architecture,
      before: first.before,
      north: first.north.stats,
      west: first.west,
      south: first.south,
    }
  } finally {
    target.dispose()
    renderer.dispose()
  }
}
