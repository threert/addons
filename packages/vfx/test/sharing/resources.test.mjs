import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, StorageBufferAttribute, StorageTexture } from 'three/webgpu'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import { shareGpuResources } from '@threert/vfx/webgpu/runtime'

const renderer = { isWebGPURenderer: true }

test('producer retirement leaves existing consumers live, then releases the original GPU objects once', () => {
  const positions = new StorageBufferAttribute(32, 4)
  const density = new StorageTexture(8, 8)
  const inputs = { positions, density }
  const released = []
  const owner = shareGpuResources(renderer, inputs, fields => released.push(fields))
  inputs.density = new StorageTexture()
  assert.throws(() => owner.acquire({ ...renderer }), { pointer: '/shared/renderer' })
  assert.equal(owner.references, 0)
  const a = owner.acquire(renderer)
  const b = owner.acquire(renderer)
  assert.equal(owner.references, 2)
  assert.equal(a.resources, b.resources)
  assert.equal(a.resources.positions, positions)
  assert.equal(a.resources.density, density)
  assert.ok(Object.isFrozen(a.resources))
  owner.dispose()
  assert.ok(owner.disposed)
  assert.throws(() => owner.acquire(renderer), /owner disposed/)
  a.dispose()
  a.dispose()
  assert.throws(() => a.resources, /lease disposed/)
  assert.equal(b.resources.density, density)
  assert.equal(owner.references, 1)
  assert.equal(released.length, 0)
  const original = b.resources
  b.dispose()
  owner.dispose()
  b.dispose()
  assert.equal(owner.references, 0)
  assert.deepEqual(released, [original])
})

test('an idle producer permits later plays and never destroys borrowed objects', () => {
  const fields = { data: { destroy: assert.fail }, atlas: { dispose: assert.fail } }
  const owner = shareGpuResources(renderer, fields)
  owner.acquire(renderer).dispose()
  assert.equal(owner.references, 0)
  const next = owner.acquire(renderer)
  assert.equal(next.resources.data, fields.data)
  next.dispose()
  owner.dispose()
})

test('throwing or reentrant cleanup is terminal and happens once', () => {
  let calls = 0
  const owner = shareGpuResources(renderer, { data: new StorageBufferAttribute(3, 4) }, () => {
    calls++
    owner.dispose()
    throw Error('lost device')
  })
  assert.throws(() => owner.dispose(), /lost device/)
  owner.dispose()
  assert.equal(calls, 1)
  assert.throws(() => owner.acquire(renderer), /owner disposed/)
})

test('a failed first update returns its lease without retiring an existing reader', async () => {
  const owner = shareGpuResources(renderer, { field: new StorageTexture() })
  const effect = defineEffect({
    duration: 1,
    create({ renderer, inputs, seed }) {
      const lease = inputs.source.acquire(renderer)
      return {
        object: new Group(),
        update() {
          if (seed === 1) throw Error('initialization failed')
          assert.ok(lease.resources.field.isTexture)
        },
        dispose: () => lease.dispose(),
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene: new Scene(), renderer, maxPlays: 2 })
  const inputs = { source: owner }
  try {
    player.play({ inputs })
    assert.throws(() => player.play({ inputs, seed: 1 }), /initialization failed/)
    assert.equal(owner.references, 1)
    owner.dispose()
    player.update(0.1)
  } finally {
    await player.dispose()
    owner.dispose()
  }
  assert.equal(owner.references, 0)
})

test('invalid producer, empty resource sets or missing references fail at publication', () => {
  assert.throws(() => shareGpuResources(null, {}), { pointer: '/shared/renderer' })
  assert.throws(() => shareGpuResources(renderer, {}), { pointer: '/shared' })
  assert.throws(() => shareGpuResources(renderer, { flow: null }), { pointer: '/shared/flow' })
  assert.throws(() => shareGpuResources(renderer, { flow: {} }, false), { pointer: '/shared/release' })
})
