import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, Texture, Vector3 } from 'three/webgpu'
import { createEffectPlayer, defineEffect, native, requiredInput } from '@threert/vfx/webgpu'

test('input bindings keep live Three.js references and isolate overrides per play', async t => {
  const target = new Group(),
    direction = new Vector3(),
    map = new Texture()
  const alternate = new Group()
  const inputs = { target, direction, map }
  let releases = 0
  map.addEventListener('dispose', () => releases++)
  const effect = defineEffect({
    duration: 1,
    inputs,
    create({ inputs: refs }) {
      const object = new Group()
      return {
        object,
        update({ inputs }) {
          assert.equal(refs, inputs)
          object.position.copy(inputs.target.position).add(inputs.direction)
          object.userData.map = inputs.map
        },
        dispose() {},
      }
    },
  })
  inputs.target = alternate
  assert.equal(effect.inputs.target, target)
  const scene = new Scene()
  const player = await createEffectPlayer(effect, { scene, maxPlays: 2 })
  t.after(() => player.dispose())
  const overrides = { target: alternate }
  const a = player.play(),
    b = player.play({ inputs: overrides })
  overrides.target = target
  assert.equal(a.layer('main').userData.map, map)
  target.position.set(4, 2, 3)
  direction.set(1, 2, 3)
  b.setInput('direction', new Vector3(4, 0, 0))
  player.update(0.1)
  assert.deepEqual(a.layer('main').position.toArray(), [5, 4, 6])
  assert.deepEqual(b.layer('main').position.toArray(), [4, 0, 0])
  a.setInput('target', alternate)
  player.update(0)
  assert.deepEqual(a.layer('main').position.toArray(), [1, 2, 3])
  assert.throws(() => b.setInput('missing', map), { pointer: '/inputs/missing' })
  a.dispose()
  assert.throws(() => a.setInput('target', target), { pointer: '/play' })
  assert.throws(() => player.play({ inputs: { invalid: map } }), { pointer: '/inputs/invalid' })
  assert.equal(player.active, 1)
  await player.dispose()
  assert.equal(releases, 0)
  assert.equal(scene.children.length, 0)
  map.dispose()
  assert.equal(releases, 1)
})

test('layers can read per-play bindings without baked defaults', async t => {
  const target = new Group()
  const component = () =>
    native({
      create({ inputs }) {
        const object = new Group()
        return {
          object,
          update() {
            object.position.copy(inputs.target.position)
          },
          dispose() {},
        }
      },
    })
  const effect = defineEffect({ duration: 1, layers: { first: component(), second: component() } })
  const player = await createEffectPlayer(effect, { scene: new Scene() })
  t.after(() => player.dispose())
  assert.throws(() => player.play({ inputs: [] }), { pointer: '/inputs' })
  assert.throws(() => player.play({ inputs: { 'bad key': target } }), { pointer: '/inputs/bad key' })
  const handle = player.play({ inputs: { target } })
  const next = new Group()
  next.position.y = 8
  handle.setInput('target', next)
  player.update(0.2)
  for (const id of ['first', 'second']) assert.equal(handle.layer(id).position.y, 8)
})

test('required references are resolved before factory creation and are local to each play', async t => {
  let created = 0
  const scene = new Scene()
  const marker = requiredInput()
  const fallback = new Vector3(0, 2, 0)
  const effect = defineEffect({
    duration: 1,
    inputs: { socket: marker, offset: fallback },
    create({ inputs }) {
      created++
      const object = new Group()
      return {
        object,
        update() {
          object.position.copy(inputs.socket.position).add(inputs.offset)
        },
        dispose() {},
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene, maxPlays: 2 })
  t.after(() => player.dispose())
  for (const inputs of [undefined, {}, { socket: undefined }, { socket: marker }]) {
    assert.throws(() => player.play({ inputs }), { pointer: '/inputs/socket' })
  }
  assert.equal(created, 0)
  assert.equal(player.active, 0)
  assert.equal(player.root.children.length, 0)
  const first = new Group(),
    second = new Group()
  second.position.x = 3
  const a = player.play({ inputs: { socket: first } })
  const b = player.play({ inputs: { socket: second, offset: new Vector3(0, 1, 0) } })
  assert.throws(() => a.setInput('socket', undefined), { pointer: '/inputs/socket' })
  assert.equal(a.layer('main').position.y, 2)
  assert.equal(b.layer('main').position.y, 1)
  a.setInput('socket', second)
  player.update(0)
  assert.equal(a.layer('main').position.x, 3)
  assert.equal(first.parent, null)
})
