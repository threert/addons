import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { planPools } from '../../src/execution/pool.ts'
import { QualityFrame } from '../../src/quality/index.ts'
import { drawOrder } from '../../src/webgpu/lifecycle/draw-order.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { captureTriggers } from '../../src/stateless/clock.ts'
import { createTable } from '../../src/webgpu/stateless/table.ts'
import { Visibility } from '../../src/webgpu/visibility.ts'
import { createStatelessPass } from '../../src/webgpu/stateless/runtime.ts'
import { embers, ink } from './fixture.ts'

const limits = checkedCapabilities({ compute: true, webgpu: true })
const frame = { clock: 3521, step: 1 / 120 }
function fixture(t, configure) {
  const storage = new Map(),
    writes = []
  const queue = {
    writeBuffer(buffer, offset, data, start, length) {
      writes.push({ buffer, offset, data: data.slice(start, start + length) })
    },
  }
  const renderer = {
    backend: {
      isWebGPUBackend: true,
      device: { limits, queue },
      has: a => storage.has(a),
      get: a => storage.get(a),
      createStorageAttribute(a) {
        storage.set(a, { buffer: {} })
      },
      destroyAttribute(a) {
        storage.delete(a)
      },
    },
  }
  const program = ink(),
    assets = createProgramResources([program])
  const doc = embers(64, true)
  const e = doc.layers.fire
  e.inputs = { direction: [0.8, 0, -0.6], gain: { param: 'power' } }
  e.settings.outputs = { echo: { ...e.settings.output, offset: [0.2, 0.2, 0] } }
  configure?.(doc, e)
  const p = compileEffect(doc, assets.resources)
  const plans = planPools([p], { maxPlays: 2, pool: { mode: 'auto' }, capabilities: limits })
  assert.equal(plans.get(p).fire.path, 'stateless')
  const quality = new QualityFrame(),
    player = new VfxPlayer()
  quality.trace = true
  t.after(() => {
    quality.dispose()
    player.dispose()
    assets.dispose()
    assert.equal(storage.size, 0)
  })

  function setup(controls) {
    const pass = createStatelessPass(assets, plans, { renderer }, controls)
    function draw(plays, options = {}) {
      const config = { ...frame, ...options }
      quality.begin(config.views, config)
      const submit = pass.prepare(plays, config, quality)
      quality.resolve()
      return submit()
    }
    return { pass, draw }
  }
  function play(name, options = {}) {
    const handle = player.play(p, options)
    return {
      handle,
      item: (extra = {}) => ({ program: p, frame: handle.frame, id: name, ...options, ...extra }),
    }
  }
  return { play, setup, player, writes, quality, plans, assets, storage, renderer }
}

test('pool ownership, dynamic launch rows, invalidated leases and retry-safe writes', t => {
  const { setup, play, player, quality, writes, renderer } = fixture(t)
  const placeholders = new Map(),
    geometry = new T.InstancedBufferGeometry(),
    material = new T.MeshBasicNodeMaterial()
  const { pass, draw } = setup({
    slot: play => (play.id === 'other' ? 0 : 1),
    mesh: (_, slot, layer, name) => {
      assert.equal(layer.key, 'fire')
      const mesh = new T.Mesh(geometry, material)
      placeholders.set(slot + '/' + name, mesh)
      return mesh
    },
  })
  try {
    assert.equal(placeholders.size, 4)
    const { item, handle } = play('child', {
      seed: 0xffffffff,
      parameters: { power: 0.75 },
      scale: 0.9,
      origin: [1, 2, 3],
    })
    const child = () => item({ qualityGroup: 'owner' })
    const other = play('other')
    player.update(0.25)
    const a = draw([child()])
    assert.equal(a.calls, 2)
    assert.equal(a.particles, 64)
    assert.equal(a.uploadedBytes, 128)
    assert.equal(a.entries[0].outputs.echo.grant, 64)
    assert.deepEqual(
      quality.requests().map(r => [r.id, r.group]),
      [['pool/5:child/fire', 'owner']],
    )
    assert.equal(placeholders.get('0/main').visible, false)
    assert.equal(placeholders.get('1/main').visible, true)
    assert.equal(writes[0].data[19], 0.75)
    assert.equal(writes[0].data[28], 0.75)

    assert.equal(draw([child()]).uploadedBytes, 0)
    handle.setParameter('power', 0.5)
    player.update(0)
    const write = renderer.backend.device.queue.writeBuffer
    renderer.backend.device.queue.writeBuffer = () => {
      throw Error('interrupted upload')
    }
    assert.throws(() => draw([child()]), /interrupted upload/)
    renderer.backend.device.queue.writeBuffer = write
    assert.equal(draw([child()]).uploadedBytes, 128)
    assert.equal(writes.at(-1).data[19], 0.5)
    assert.equal(writes.at(-1).data[28], 0.5)
    assert.equal(draw([child(), other.item()]).uploadedBytes, 128)
    assert.equal(draw([other.item(), child()]).uploadedBytes, 0)
    quality.begin()
    const stale = pass.prepare([child(), other.item()], frame, quality)
    quality.resolve()
    pass.stop('owner')
    assert.equal(placeholders.get('1/main').visible, false)
    assert.equal(placeholders.get('1/echo').geometry.instanceCount, 0)
    assert.equal(placeholders.get('0/main').visible, true)
    assert.equal(stale().particles, 64)
    assert.throws(stale, /expired stateless draw/)
    assert.equal(draw([]).calls, 0)
    assert.ok(pass.root.children.every(m => !m.visible))
  } finally {
    pass.dispose()
    pass.dispose()
    geometry.dispose()
    material.dispose()
  }
})

test('a free slot can be rebound without disturbing an unrelated play', t => {
  const { setup, play, player, quality } = fixture(t)
  const { pass, draw } = setup()
  try {
    const a = play('a'),
      b = play('b', { origin: [3, 0, 0] }),
      c = play('c', { origin: [2, 0, 0] })
    player.update(0.1)
    const rows = [a.item(), b.item()]
    assert.equal(draw(rows).particles, 128)
    assert.throws(() => draw([...rows, c.item()]), /exceed prepared stateless slots/)
    pass.stop('a')
    const current = [b.item(), c.item()]
    assert.equal(draw(current).uploadedBytes, 128)
    assert.equal(draw(current, { visible: () => false }).calls, 0)
    assert.equal(quality.stats.requested, 0)
    const camera = new T.PerspectiveCamera(38, 1, 0.05, 100)
    camera.position.x = 1000
    assert.equal(draw(current, { views: [camera], quality: 'full' }).particles, 128)
    const culled = draw(current, { views: [camera], quality: 'adaptive' })
    assert.equal(culled.calls, 0)
    assert.equal(culled.culled, 128)
    assert.equal(quality.stats.culled, 128)
    const changed = draw(current, { budget: 9, outputVisible: (_, __, name) => name !== 'echo' })
    assert.equal(changed.particles, 9)
    assert.equal(changed.dropped, 119)
    assert.equal(changed.calls, 2)
    assert.equal(changed.uploadedBytes, 0)
    assert.ok(changed.entries.every(row => !row.outputs.echo.visible && row.outputs.main.grant === row.grant))
  } finally {
    pass.dispose()
  }
})

test('transparent outputs keep their authored order across different launch widths', t => {
  const { setup, play, player, plans } = fixture(t, doc => {
    doc.timeline.accent = { kind: 'burst', layer: 'fire', count: 13 }
  })
  const a = play('foreground'),
    order = drawOrder()
  t.after(() => order.dispose())
  for (const [program, decisions] of plans) order.reserve(program, decisions)
  player.update(0.1)
  for (const controls of [undefined, { mesh: order.mesh, slot: () => 0 }]) {
    const { pass, draw } = setup(controls)
    try {
      const report = draw([a.item()], { budget: 17 })
      const live = pass.root.children.filter(m => m.visible).sort((a, b) => a.id - b.id)
      assert.equal(new Set(live.map(m => m.renderOrder)).size, 1)
      assert.deepEqual(
        live.map(m => m.userData.vfx.output),
        ['main', 'main', 'echo', 'echo'],
      )
      assert.deepEqual(
        live.map(m => m.geometry.instanceCount),
        [14, 3, 14, 3],
      )
      assert.equal(report.particles, 17)
      assert.equal(report.calls, 4)
      assert.equal(report.uploadedBytes, 256)
    } finally {
      pass.dispose()
    }
  }
})

test('a long player frame spans ordinal and clock rollover, then drains only its sampled tail', t => {
  const { setup, play, player, writes } = fixture(t, (doc, e) => {
    e.inputs = {
      tint: [0.5, 0.25, 1],
      direction: [1, 0, 0],
      gain: {
        linear: [
          [0, 0],
          [0.003072, 1],
        ],
      },
    }
    e.settings.lifetime = 0.003072
    e.settings.motion.position = [0, 0, 1]
    doc.timeline.fire.every = 0.001024
    doc.finish = 'manual'
  })
  const { pass, draw } = setup()
  try {
    const epoch = 16 * 2 ** 32,
      n = 2 ** 26
    const { handle, item } = play('wrapped', {
      seed: 0xfedcba98,
      origin: [1, 2, 3],
      scale: 2,
      quaternion: [0, 0, 1, 0],
    })
    // At this boundary the first launch is before the wrap, the second
    // exactly at it and the third after it. No intervening frame is sampled.
    player.update((epoch + 1524) / 1e6)
    const { bursts } = handle.frame
    assert.deepEqual(
      bursts.map(b => b.index),
      [n - 1, n, n + 1],
    )
    const initial = draw([item()])
    assert.equal(initial.particles, 192)
    assert.equal(initial.uploadedBytes, 384)
    assert.equal(initial.calls, 2)
    assert.equal(writes.length, 1)
    for (let i = 0; i < 3; i++) {
      const b = bursts[i],
        data = writes[0].data.subarray(i * 32, (i + 1) * 32)
      assert.deepEqual(Array.from(data.subarray(0, 3)), [-1, 2, 3])
      assert.deepEqual(Array.from(data.subarray(16, 19)), b.tint)
      assert.equal(data[19], Math.fround(b.gain))
      assert.equal(data[3], Math.fround(b.start))
      assert.equal(data[11] + data[15] * 65536, Math.round(b.start * 1e6) >>> 0)
      assert.equal(data[22] + data[23] * 65536, (b.index * b.count) >>> 0)
      assert.equal(data[27], 2)
    }
    handle.stop('drain')
    assert.equal(draw([item()]).uploadedBytes, 0)
    player.update(0.001024)
    assert.deepEqual(
      handle.frame.bursts.map(b => b.index),
      [n, n + 1],
    )
    assert.equal(draw([item()]).uploadedBytes, 256)
    assert.equal(writes.at(-1).data[19], Math.fround(handle.frame.bursts[0].gain))
    player.update(0.002048)
    assert.equal(handle.state, 'stopped')
    assert.equal(draw([item()]).particles, 0)
    assert.ok(pass.root.children.every(m => !m.visible))
  } finally {
    pass.dispose()
  }
})

test('a seek retries failed trigger writes and keeps later identical rows clean', t => {
  const { plans, writes, renderer } = fixture(t)
  const [program, rows] = plans.entries().next().value
  const table = createTable(rows.fire.stateless[0], renderer.backend)
  const views = new Visibility(),
    queue = renderer.backend.device.queue,
    write = queue.writeBuffer
  const triggers = captureTriggers(program, 1, [{ origin: [1, 2, 3] }])
  const counts = { candidates: 0, culled: 0, dropped: 0, particles: 0, bursts: 0, uploadedBytes: 0 }
  try {
    const prepared = table.prepare(triggers, () => 2)
    const seek = () => {
      const frame = { ...counts }
      table.update(prepared, 50000, program.durationUs, 64, views, frame)
      return frame.uploadedBytes
    }
    queue.writeBuffer = () => {
      throw Error('interrupted seek')
    }
    assert.throws(seek, /interrupted seek/)
    queue.writeBuffer = write
    assert.equal(seek(), 128)
    assert.equal(seek(), 0)
    assert.equal(writes.length, 1)
  } finally {
    queue.writeBuffer = write
    table.dispose()
  }
})

test('out-of-range world bounds reject before a table write and preserve the next draw', t => {
  const { setup, play, player, writes } = fixture(t)
  const { pass, draw } = setup()
  try {
    const a = play('scaled')
    player.update(0.1)
    for (const scale of [1e-80, 1e38]) {
      assert.throws(() => draw([a.item({ scale })]), /world bounds exceed device precision/)
    }
    assert.equal(writes.length, 0)
    assert.equal(draw([a.item()]).uploadedBytes, 128)
    assert.equal(writes.length, 1)
  } finally {
    pass.dispose()
  }
})

test('setup errors release tables already allocated for sibling slots', t => {
  const { setup, storage, assets } = fixture(t)
  assert.throws(
    () =>
      setup({
        mesh: (_, index) => {
          if (index) throw Error('cancelled second slot')
        },
      }),
    /cancelled second slot/,
  )
  assert.equal(storage.size, 0)
  assert.equal(assets.disposed, false)
})
