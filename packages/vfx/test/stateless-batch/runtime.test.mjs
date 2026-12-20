import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { planPools } from '../../src/execution/pool.ts'
import { QualityFrame } from '../../src/quality/index.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { createStatelessPass } from '../../src/webgpu/stateless/runtime.ts'
import { embers, ink } from '../stateless/fixture.ts'

function setup(t) {
  const storage = new Map(),
    writes = []
  const limits = checkedCapabilities({ webgpu: true, compute: true })
  const queue = {
    writeBuffer(_buffer, offset, data, start, length) {
      writes.push({ offset, data: data.slice(start, start + length) })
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
  const source = embers(64, true)
  const emitter = source.layers.fire
  emitter.settings.outputs = { halo: { ...emitter.settings.output } }
  const assets = createProgramResources([ink()]),
    program = compileEffect(source, assets.resources)
  const pool = { mode: 'auto', batching: true },
    plans = planPools([program], { maxPlays: 5, pool, capabilities: limits })
  const player = new VfxPlayer(),
    quality = new QualityFrame(),
    handles = []
  const pass = createStatelessPass(assets, plans, { renderer, pool })
  t.after(() => {
    pass.dispose()
    pass.dispose()
    quality.dispose()
    player.dispose()
    assets.dispose()
    assert.equal(storage.size, 0)
  })
  function play(id, value, qualityGroup) {
    const handle = player.play(program, { origin: [value, 1, 2], parameters: { power: value } })
    handles.push(handle)
    return {
      id,
      program,
      qualityGroup,
      get frame() {
        return handle.frame
      },
    }
  }
  function draw(plays, options = {}) {
    const frame = { step: 1 / 60, clock: 1e4, ...options }
    quality.begin([], frame)
    const submit = pass.prepare(plays, frame, quality)
    quality.resolve()
    return submit()
  }
  return { pass, play, draw, handles, player, queue, storage, writes }
}

test('one table, independent output masks and stable per-play slots across cancellation', t => {
  const { pass, play, draw, player, storage, writes } = setup(t)
  const list = [play('A', 0.25), play('child', 0.5, 'owner'), play('B', 0.75)]
  assert.equal(storage.size, 1)
  assert.equal([...storage.keys()][0].array.byteLength, 5 * 128)
  player.update(0.1)
  const initial = draw(list)
  assert.equal(initial.calls, 2)
  assert.equal(initial.particles, 192)
  assert.equal(initial.uploadedBytes, 384)
  assert.deepEqual(initial.batching, { groups: 2, logicalCalls: 6, savedCalls: 4, uniformBytes: 160 })
  assert.deepEqual(
    initial.entries.map(e => e.slot),
    [0, 1, 2],
  )
  assert.equal(writes.length, 1)
  assert.equal(writes[0].data.byteLength, 384)
  assert.deepEqual(
    [28, 60, 92].map(index => writes[0].data[index]),
    [0.25, 0.5, 0.75],
  )
  const [main, halo] = pass.root.children
  assert.equal(pass.root.children.length, 2)
  assert.ok(main.userData.vfx.batched && halo.userData.vfx.batched)
  const shuffled = draw(list.toReversed(), {
    outputVisible: (id, _, name) => id === 'child' || name === 'halo',
  })
  assert.deepEqual(
    shuffled.entries.map(e => e.slot),
    [2, 1, 0],
  )
  assert.equal(shuffled.uploadedBytes, 0)
  assert.equal(main.geometry.instanceCount, 64)
  assert.equal(halo.geometry.instanceCount, 192)
  pass.stop('owner')
  assert.equal(main.visible, false)
  assert.equal(main.geometry.instanceCount, 0)
  assert.equal(halo.geometry.instanceCount, 128)
  list[1] = play('replacement', 0.875)
  player.update(0.1)
  const next = draw(list, { budget: 7 })
  assert.equal(next.particles, 7)
  assert.equal(next.uploadedBytes, 128)
  assert.equal(next.entries[1].slot, 1)
  assert.equal(writes.at(-1).offset, 128)
  assert.equal(writes.at(-1).data[28], 0.875)
  assert.equal(main.geometry.instanceCount, 7)
  assert.equal(halo.geometry.instanceCount, 7)
  const hidden = draw(list, { budget: 0 })
  assert.equal(hidden.calls, 0)
  assert.equal(hidden.batching.uniformBytes, 0)
  assert.ok(pass.root.children.every(m => !m.visible))
})

test('disjoint table writes skip unchanged slots and a failed physical upload remains retryable', t => {
  const { pass, play, draw, player, handles, queue, writes } = setup(t)
  const list = [play('A', 0.1), play('B', 0.2), play('C', 0.3)]
  player.update(0.04)
  draw(list)
  writes.length = 0
  handles[0].setParameter('power', 0.625)
  handles[2].setParameter('power', 0.875)
  player.update(0)
  const original = queue.writeBuffer
  queue.writeBuffer = (...args) => {
    if (args[1] === 256) throw Error('interrupted second range')
    original(...args)
  }
  assert.throws(() => draw(list, { budget: 9 }), /second range/)
  assert.equal(pass.root.children[0].geometry.instanceCount, 192)
  queue.writeBuffer = original
  writes.length = 0
  const resumed = draw(list.toReversed(), { budget: 9 })
  assert.equal(resumed.uploadedBytes, 256)
  assert.deepEqual(
    writes.map(w => [w.offset, w.data.byteLength, w.data[28]]),
    [
      [0, 128, 0.625],
      [256, 128, 0.875],
    ],
  )
  assert.equal(pass.root.children[0].geometry.instanceCount, 9)
  assert.equal(draw(list).uploadedBytes, 0)
  assert.equal(writes.length, 2)
})
