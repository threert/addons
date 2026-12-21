import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import {
  defineEffect,
  mesh,
  instances,
  native,
  ribbon,
  anchor,
  defineGeometry,
  defineMotion,
  createEffectPlayer,
} from '@threert/vfx/webgpu'

const make = (layers, options = {}) => defineEffect({ id: 'Test', duration: 1, layers, ...options })
const empty = native({ create: () => ({ object: new T.Group(), dispose() {} }) })

test('native closures and layer windows react to absolute and external signals', async () => {
  const trace = []
  const component = native({
    create({ seed, camera }) {
      assert.equal(seed, 7)
      assert.ok(camera.isCamera)
      return {
        object: new T.Group(),
        update(frame) {
          trace.push([frame.time, frame.dt, frame.since('ignition'), frame.params.heat])
        },
        dispose() {
          trace.push('released')
        },
      }
    },
  })
  const effect = make(
    { spark: component },
    {
      params: { heat: 1 },
      timeline: [
        { layer: 'spark', on: 'strike', start: 0.125, duration: 0.5 },
        { signal: 'ignition', at: 0.375 },
        { signal: 'ignition', at: 0.5 },
      ],
    },
  )
  const scene = new T.Scene()
  const player = await createEffectPlayer(effect, { scene, camera: new T.Camera() })
  const play = player.play({ seed: 7 })
  assert.throws(() => player.play(), /concurrent/)
  assert.throws(() => play.setParameter('missing', 0))
  assert.throws(() => player.update(-1))
  player.update(0.125)
  play.signal('strike')
  player.update(0.125)
  play.setParameter('heat', 4)
  player.update(0.375)
  player.update(0.125)
  assert.equal(play.layer('spark').parent.visible, false)
  player.update(0.25)
  assert.deepEqual(trace, [[0, 0, Infinity, 1], [0.375, 0.375, 0.125, 4], 'released'])
  assert.equal(player.active, 0)
  assert.throws(() => play.signal('strike'))
  await player.dispose()
  await player.dispose()
  assert.equal(scene.children.length, 0)
})

test('binding and launch order are independent, per-play state stays isolated, shared geometry releases once', async () => {
  let built = 0,
    disposed = 0
  const geo = defineGeometry({
    kind: 'factory',
    shared: true,
    create() {
      built++
      const g = new T.BoxGeometry()
      g.addEventListener('dispose', () => disposed++)
      return g
    },
  })
  const material = new T.MeshBasicMaterial()
  const tip = anchor('gears', [0, 1, 0], 1)
  const observed = []
  const effect = make(
    {
      output: native({
        dependsOn: [tip],
        create: () => ({
          object: new T.Group(),
          update(f) {
            const s = f.sample(tip)
            observed.push([s.position[0], s.speed])
          },
          dispose() {},
        }),
      }),
      trail: ribbon({ source: tip }),
      gears: instances({
        geometry: geo,
        count: 2,
        material,
        motion: defineMotion({
          sample({ time, index, params }, target) {
            target.position.x = index + params.speed * time
          },
        }),
      }),
    },
    { params: { speed: 1 } },
  )
  const player = await createEffectPlayer(effect, { scene: new T.Scene(), maxPlays: 2 })
  const a = player.play({ origin: [2, 0, 0] })
  const b = player.play({ params: { speed: 3 } })
  assert.equal(player.sharedGeometries, 1)
  assert.equal(built, 1)
  player.update(0.5)
  assert.deepEqual(observed, [
    [3, 0],
    [1, 0],
    [3.5, 1],
    [2.5, 3],
  ])
  a.dispose()
  assert.equal(disposed, 0)
  assert.equal(b.disposed, false)
  player.update(0.5)
  assert.equal(disposed, 1)
  await player.dispose()
  material.dispose()
})

test('cycles, undeclared reads, missing modules and unsupported CPU anchors fail before rendering', async () => {
  const source = anchor('wave')
  const gpu = mesh({
    geometry: new T.BoxGeometry(),
    material: new T.MeshBasicNodeMaterial(),
    motion: defineMotion({ gpu: () => ({}) }),
  })
  assert.throws(() => make({ wave: gpu, trail: ribbon({ source }) }), /GPU motion/)
  assert.throws(() => make({ trail: ribbon({ source }) }))
  assert.throws(() => make({ wave: native({ ...empty, dependsOn: ['wave'] }) }))
  assert.throws(() => make({ wave: empty }, { timeline: [{ layer: 'wave', start: 0.5, duration: 2 }] }))
  assert.throws(() => make({ wave: empty }, { params: { heat: Infinity } }))
  const effect = make({
    wave: empty,
    read: native({
      create: () => ({
        object: new T.Group(),
        update(f) {
          f.sample(source)
        },
        dispose() {},
      }),
    }),
  })
  const player = await createEffectPlayer(effect, { scene: new T.Scene() })
  assert.throws(() => player.play(), /dependency/)
  assert.equal(player.root.children.length, 0)
  await player.dispose()
})

test('a failed launch rolls back owned resources and leaves a prior play attached', async () => {
  let disposed = 0
  const effect = make({
    head: native({
      create() {
        return {
          object: new T.Group(),
          dispose() {
            disposed++
          },
        }
      },
    }),
    tail: native({
      create({ seed }) {
        if (seed === 1) throw Error('failed creation')
        return empty.create({})
      },
    }),
  })
  const player = await createEffectPlayer(effect, { scene: new T.Scene(), maxPlays: 2 })
  const keep = player.play()
  assert.throws(() => player.play({ seed: 1 }), /failed creation/)
  assert.equal(disposed, 1)
  assert.equal(player.active, 1)
  for (let i = 0; i < 60; i++) player.update(1 / 60)
  assert.equal(keep.disposed, true)
  assert.equal(disposed, 2)
  await player.dispose()
})

test('procedural events activate dependents on the emitting frame with independent clocks', async () => {
  const trace = []
  const effect = make(
    {
      flare: native({
        dependsOn: ['strike'],
        create: () => ({
          object: new T.Group(),
          update(f) {
            trace.push([f.elapsed, f.time, f.since('hit')])
          },
          dispose() {},
        }),
      }),
      strike: native({
        create: () => {
          let hit = false
          return {
            object: new T.Group(),
            update(f) {
              if (f.time >= 0.25 && !hit) {
                hit = true
                f.emit('hit')
              }
            },
            dispose() {},
          }
        },
      }),
    },
    { timeline: [{ layer: 'flare', on: 'hit', start: 0, duration: 0.5 }] },
  )
  const player = await createEffectPlayer(effect, { scene: new T.Scene() })
  player.play()
  for (let k = 0; k < 3; k++) player.update(0.25)
  assert.deepEqual(trace, [
    [0.25, 0, 0],
    [0.5, 0.25, 0.25],
  ])
  await player.dispose()
})

test('empty geometry stops drawing and resumes with the next nonempty range', async () => {
  const material = new T.MeshBasicMaterial()
  const geometry = defineGeometry({
    kind: 'factory',
    create: () => new T.PlaneGeometry(1, 1),
    update(g, { time }) {
      g.setDrawRange(0, time > 0.25 && time < 0.7 ? 6 : 0)
    },
  })
  const effect = make({ variable: mesh({ geometry, material }) })
  const player = await createEffectPlayer(effect, { scene: new T.Scene() })
  const h = player.play()
  const group = h.layer('variable').parent
  assert.equal(group.visible, false)
  player.update(0.5)
  assert.equal(group.visible, true)
  player.update(0.25)
  assert.equal(group.visible, false)
  await player.dispose()
  material.dispose()
})

test('one native factory can play directly, keep independent state and release once', async () => {
  const trace = []
  const scene = new T.Scene()
  const effect = defineEffect({
    duration: 0.5,
    params: { speed: 1 },
    timeline: [{ signal: 'hit', at: 0.25 }],
    create({ seed }) {
      const object = new T.Object3D()
      return {
        object,
        update({ time, params, since }) {
          object.position.x = time * params.speed
          object.visible = Number.isFinite(since('hit'))
        },
        dispose() {
          trace.push(seed)
        },
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene, maxPlays: 2 })
  const a = player.play({ seed: 2 })
  const b = player.play({ seed: 4, params: { speed: 2 } })
  assert.notEqual(a.layer('main'), b.layer('main'))
  assert.equal(a.layer('main').visible, false)
  player.update(0.25)
  assert.equal(a.layer('main').visible, true)
  assert.equal(a.layer('main').position.x, 0.25)
  assert.equal(b.layer('main').position.x, 0.5)
  a.dispose()
  player.update(0.25)
  assert.equal(player.active, 0)
  await player.dispose()
  assert.deepEqual(trace, [2, 4])
  assert.equal(scene.children.length, 0)
})
test('ambiguous authoring choices and missing simulation preparation fail at definition', () => {
  assert.throws(() => defineEffect({ duration: 1, create: empty.create, layers: { test: empty } }), {
    pointer: '/create',
  })
  assert.throws(() => defineEffect({ duration: 1, layers: {}, simulation: { definition: {} } }), {
    pointer: '/simulation',
  })
})
