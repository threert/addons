import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, Vector3 } from 'three/webgpu'
import { anchor, createEffectPlayer, defineEffect, native } from '@threert/vfx/webgpu'

test('the player prepares once, gives fresh plays the same lease and closes after every play', async () => {
  const scene = new Scene(),
    log = []
  const effect = defineEffect({
    duration: 1,
    async prepare(context) {
      assert.equal(context.scene, scene)
      log.push('prepare')
      return {
        geometry: new Group(),
        async dispose() {
          await Promise.resolve()
          log.push('release')
        },
      }
    },
    create({ resources, seed }) {
      log.push(resources.geometry)
      if (seed === 3) throw Error('construction')
      return {
        object: new Group(),
        dispose() {
          log.push(seed)
        },
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene, maxPlays: 2 })
  const first = player.play({ seed: 1 })
  player.play({ seed: 2 })
  first.stop()
  assert.throws(() => player.play({ seed: 3 }), /construction/)
  assert.equal(player.active, 1)
  await player.dispose()
  await player.dispose()
  assert.deepEqual(log, ['prepare', log[1], log[1], 1, log[1], 2, 'release'])
  const other = await createEffectPlayer(effect, { scene })
  other.play()
  assert.notEqual(log[7], log[1])
  await other.dispose()
  assert.equal(scene.children.length, 0)
})
test('aborted preparation, invalid resources and teardown failures leave no roots', async () => {
  const scene = new Scene(),
    controller = new AbortController()
  let releases = 0
  const create = () => ({
    object: new Group(),
    dispose() {
      throw Error('play release')
    },
  })
  const effect = prepare => defineEffect({ duration: 1, prepare, create })
  await assert.rejects(
    createEffectPlayer(
      effect(async ({ signal }) => {
        assert.equal(signal, controller.signal)
        controller.abort()
        return {
          dispose() {
            releases++
          },
        }
      }),
      { scene, signal: controller.signal },
    ),
    { name: 'AbortError' },
  )
  assert.equal(releases, 1)
  await assert.rejects(
    createEffectPlayer(
      effect(() => ({})),
      { scene },
    ),
    { pointer: '/prepare' },
  )
  await assert.rejects(
    createEffectPlayer(
      effect(async () => {
        throw Error('load failed')
      }),
      { scene },
    ),
    /load failed/,
  )
  const p = await createEffectPlayer(
    effect(() => ({
      dispose() {
        releases++
      },
    })),
    { scene },
  )
  p.play()
  await assert.rejects(p.dispose(), /play release/)
  assert.equal(releases, 2)
  assert.equal(scene.children.length, 0)
})
test('mount and local transforms precede time zero, follow the parent and never own its siblings', async () => {
  const scene = new Scene(),
    bone = new Group(),
    sibling = new Group(),
    trace = []
  scene.add(bone)
  bone.add(sibling)
  bone.position.set(3, 2, 0)
  const effect = defineEffect({
    duration: 1,
    create() {
      const object = new Group()
      object.position.x = 1
      return {
        object,
        update() {
          trace.push(object.getWorldPosition(new Vector3()).toArray())
        },
        dispose() {},
      }
    },
  })
  const p = await createEffectPlayer(effect, { scene })
  for (const options of [
    { scale: 0 },
    { scale: NaN },
    { quaternion: [1, 2, 3, 4] },
    { parent: {} },
    { origin: [NaN, 0, 0] },
  ])
    assert.throws(() => p.play(options))
  const h = p.play({ parent: bone, origin: [1, 0, 0], scale: 2, quaternion: [0, 0, 1, 0] })
  assert.equal(h.root.parent, bone)
  bone.position.x = 5
  p.update(1)
  assert.deepEqual(trace, [
    [2, 2, 0],
    [4, 2, 0],
  ])
  assert.deepEqual(bone.children, [sibling])
  await p.dispose()
})
test('mounted simulation receives world transforms while live anchors track subsequent motion', async () => {
  const scene = new Scene(),
    bone = new Group()
  scene.add(bone)
  bone.scale.setScalar(2)
  bone.position.x = 4
  const emitted = []
  const effect = defineEffect({
    duration: 1,
    layers: { tip: native({ create: () => ({ object: new Group(), dispose() {} }) }) },
    simulation: {
      definition: { bindings: { tip: {} } },
      anchors: { tip: anchor('tip') },
      async prepare() {
        return {
          root: new Group(),
          play(opts) {
            emitted.push(opts)
            return { dispose() {} }
          },
          update() {},
          async dispose() {},
        }
      },
    },
  })
  const p = await createEffectPlayer(effect, { scene, camera: {}, renderer: {} })
  p.play({ parent: bone, origin: [2, 0, 0], quaternion: [0, 0, 1, 0], scale: 1.5 })
  assert.deepEqual(emitted[0].origin, [8, 0, 0])
  assert.equal(emitted[0].scale, 3)
  assert.deepEqual(emitted[0].quaternion, [0, 0, 1, 0])
  bone.position.x = 7
  p.update(0.1)
  assert.deepEqual(emitted[0].bindings.tip(), [11, 0, 0])
  await p.dispose()
  assert.equal(bone.children.length, 0)
})
