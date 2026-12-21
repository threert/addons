import test from 'node:test'
import assert from 'node:assert/strict'
import { PlaneGeometry, Scene } from 'three/webgpu'
import { float, screenUV, vec4 } from 'three/tsl'
import { defineMaterial } from '@threert/materials'
import { createEffectPlayer, defineEffect, instances, mesh, native } from '@threert/vfx/webgpu'

test('mesh binding derives eye depth at screen UV while respecting an explicit depth input', () => {
  const initial = float(1)
  const replacement = float(2)
  const depths = []
  const material = defineMaterial({
    id: 'ReadDepth',
    requirements: { sceneDepth: true },
    fragment(ctx) {
      depths.push(ctx.sceneDepth)
      return vec4(1)
    },
  })
  const sampleSceneDepth = uv => {
    assert.equal(uv, screenUV)
    return initial
  }
  material.createMeshMaterial({ sampleSceneDepth }).dispose()
  material.createMeshMaterial({ sampleSceneDepth, sceneDepth: replacement }).dispose()
  assert.deepEqual(depths, [initial, replacement])
})

test('managed layers borrow scene inputs per player and undo routes on retirement or failed setup', async t => {
  const scene = new Scene()
  const geometry = new PlaneGeometry()
  t.after(() => geometry.dispose())
  const routes = new Set()
  const inputs = { sceneColor: () => vec4(1), sampleSceneDepth: () => float(2) }
  const pipeline = {
    inputs,
    route(object, stage) {
      assert.equal(stage, 'effects')
      routes.add(object)
      return () => routes.delete(object)
    },
  }
  const reader = defineMaterial({
    id: 'ReadBackdrop',
    requirements: { sceneDepth: true, sceneColor: true },
    fragment(ctx) {
      assert.equal(ctx.sceneColor, inputs.sceneColor)
      assert.equal(ctx.sampleSceneDepth, inputs.sampleSceneDepth)
      assert.ok(ctx.sceneDepth?.isNode)
      return vec4(1)
    },
  })
  const layer = mesh({ geometry, material: reader })
  const effect = defineEffect({ duration: 1, layers: { layer } })
  const missing = await createEffectPlayer(effect, { scene })
  assert.throws(() => missing.play(), { pointer: '/pipeline' })
  await missing.dispose()
  const player = await createEffectPlayer(effect, { scene, pipeline, maxPlays: 2 })
  const a = player.play()
  const b = player.play()
  assert.equal(routes.size, 2)
  a.dispose()
  assert.deepEqual([...routes], [b.layer('layer')])
  await player.dispose()
  assert.equal(routes.size, 0)
  const failing = defineEffect({
    duration: 1,
    layers: {
      copies: instances({ geometry, material: reader, count: 2 }),
      tail: native({
        dependsOn: ['copies'],
        create(ctx) {
          assert.equal(ctx.pipeline, pipeline)
          assert.equal(routes.size, 1)
          throw Error('asset unavailable')
        },
      }),
    },
  })
  const retry = await createEffectPlayer(failing, { scene, pipeline })
  assert.throws(() => retry.play(), /asset unavailable/)
  assert.equal(routes.size, 0)
  await retry.dispose()
  assert.equal(scene.children.length, 0)
})
