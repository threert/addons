import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { initial, mix } from '../../src/model.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { definition, resources } from './fixture.ts'

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, a + ' differs from ' + b)
function match(actual, expected) {
  assert.equal(actual.length, expected.length)
  for (const [i, v] of expected.entries()) near(actual[i], v)
}
function setup(t, source = definition(), options = {}, input = {}) {
  const assets = resources(),
    player = new VfxPlayer()
  const program = compileEffect(source, assets.resources)
  const fx = createRenderer(assets, [program], { mode: 'cpu', maxParticles: 1, ...options })
  const h = player.play(program, input)
  const handle = {
    id: 'carrier',
    program,
    get frame() {
      return h.frame
    },
  }
  const draw = (options = {}, play = handle) => fx.draw([play], { clock: h.time, step: 0.05, ...options })
  const group = name => [...fx.particles.groups.values()].find(g => g.batch.mesh.name === name)
  const row = (i, name = 'Shell | mesh') => group(name).batch.data.slice(i * 24, i * 24 + 24)
  t.after(() => {
    player.dispose()
    fx.dispose()
    assets.dispose()
  })
  return { assets, player, program, fx, h, handle, draw, group, row }
}

test('one live ID, attribute row, motion and quality grant feed eight independent outputs', t => {
  const f = setup(t)
  const warm = f.fx.particles.prewarm()
  assert.equal(warm.groups, 3)
  assert.equal(warm.capacity, 6)
  f.player.update(0)
  f.draw()
  f.player.update(0.25)
  let reads = 0
  const frame = f.h.frame,
    data = frame.data
  const spy = {
    ...f.handle,
    frame: {
      ...frame,
      data: {
        ...data,
        particle(...args) {
          reads++
          return data.particle(...args)
        },
      },
    },
  }
  const stats = f.draw({ budget: 1 }, spy)
  assert.equal(reads, 1)
  assert.equal(f.h.data.stats.particles, 1)
  assert.equal(f.h.data.stats.attributes, 1)
  assert.equal(stats.quality.byKind.particles.requested, 1)
  assert.equal(stats.quality.byKind.particles.drawn, 1)
  assert.equal(stats.motionSamples, 1)
  assert.equal(stats.submitted, 6)
  assert.equal(stats.uploadedBytes, 6 * 96)
  assert.equal(stats.trailHeads, 2)
  assert.equal(stats.trails.histories, 2)
  assert.equal(stats.trails.submitted, 2)
  assert.equal(stats.totalCalls, 4)
  assert.equal(stats.batches.length, 1)
  assert.deepEqual(
    stats.batches[0].outputs.map(x => [x.name, x.first, x.drawn]),
    [
      ['main', 0, 1],
      ['left', 1, 1],
      ['right', 2, 1],
      ['red', 0, 1],
      ['blue', 1, 1],
      ['flash', 0, 1],
      ['silkL', 0, 1],
      ['silkR', 1, 1],
    ],
  )
  const left = f.row(1),
    right = f.row(2)
  match(f.row(0).slice(0, 4), [0.25, 0, 0, 0.25])
  match(left.slice(0, 3), [0.25 - 0.15 - 0.5 * Math.SQRT1_2, 0.18, 0.5 * Math.SQRT1_2])
  match(right.slice(0, 3), [0.25 + 0.15 + 0.5 * Math.SQRT1_2, 0.18, 0.5 * Math.SQRT1_2])
  match(left.slice(16, 20), [0.16, 0.45, 1, 1])
  match(right.slice(16, 20), [0.1, 0.94, 0.72, 1])
  assert.equal(f.draw().uploadedBytes, 0)
  assert.equal(f.draw().trails.points, 4)
})

test('the hinge fixes the local root through parent rotation, scale, render masks and beat updates', t => {
  const f = setup(t)
  f.handle.scale = 2
  f.handle.quaternion = [0, 0, Math.SQRT1_2, Math.SQRT1_2]
  let id
  for (let i = 0; i <= 18; i++) {
    f.player.update(i ? 0.05 : 0)
    const a = f.draw()
    const { time, bursts, data } = f.h.frame
    const sample = data.particle(bursts[0], 0, [0, 0, 0])
    id ??= sample.id
    assert.equal(sample.id, id)
    near(sample.attributes.pulse, time)
    const body = f.row(0),
      left = f.row(1),
      right = f.row(2)
    match(body.slice(0, 3), [0, 2 * time, 0])
    for (const [sign, row] of [
      [-1, left],
      [1, right],
    ]) {
      const root = new T.Vector3((-sign * row[12]) / 2, 0, 0)
      root.applyQuaternion(new T.Quaternion().fromArray(row, 8)).add(new T.Vector3().fromArray(row))
      match(root.toArray(), [-0.36, 2 * time + 0.3 * sign, 0])
    }
    near(left[18], 0.5 + 2 * time)
    const hidden = f.draw({ outputVisible: (_p, _l, name) => name !== 'left' && name !== 'silkL' })
    assert.equal(hidden.submitted, 5)
    assert.equal(hidden.trails.histories, 1)
    assert.deepEqual(a.quality, hidden.quality)
    assert.deepEqual(f.row(0), body)
    assert.deepEqual(f.row(1), right)
    assert.equal(f.draw({ budget: 0 }).visible, 0)
    assert.equal(f.draw().visible, 1)
    assert.deepEqual(f.row(1), left)
    assert.deepEqual(f.row(2), right)
  }
})

test('sibling intervals share sampled identities after deaths, non-contiguous grants and hidden primaries', t => {
  const source = definition(),
    profile = source.layers.unit.settings
  delete source.data
  source.timeline.flight.count = 79
  profile.lifetime = [0.2, 1.2]
  profile.startSize = [0.1, 1]
  profile.startColor = { from: [0.2, 0.4, 0.6, 1], to: [0.8, 0.9, 1, 1] }
  profile.motion.shape = { kind: 'box', offset: [0, 0, 0], angles: [0, 0, 0], scale: [4, 4, 4] }
  const basic = { shape: { kind: 'sprite' }, material: 'Glass' }
  profile.output = { ...basic, atlas: { columns: 2, rows: 2, frame: 'random' } }
  profile.outputs = {
    twin: {
      ...basic,
      offset: [0.4, 0, 0],
      rotation: [0, 0, Math.PI / 2],
      scale: [2, 0.5, 1],
      atlas: { columns: 5, rows: 3, frame: 'random' },
      bindings: {
        gain: {
          curve: [
            [0, 0],
            [1, 1],
          ],
          sample: 'stepStart',
        },
      },
      opacity: [
        [0, 1],
        [1, 0],
      ],
      size: [
        [0, 1],
        [1, 3],
      ],
    },
    muted: { ...basic, visible: false },
  }
  const f = setup(t, source, { maxParticles: 7 })
  f.handle.seed = 15
  f.player.update(0.6)
  const stats = f.draw(),
    name = 'Glass | sprite'
  assert.equal(stats.submitted, 14)
  assert.equal(stats.motionSamples, 7)
  assert.equal(stats.visible, 7)
  assert.equal(stats.calls, 1)
  assert.equal(stats.batches[0].outputs.length, 2)
  assert.equal(stats.materialBindings.poolBytes, 0)
  assert.equal(stats.materialBindings.tableBytes, 3 * 17 * 16)
  const alive = []
  for (let i = 0; i < 79; i++) {
    const seed = mix(f.handle.seed ^ f.program.layers.unit.salt, i),
      init = initial(profile, seed)
    if (init.life > 0.6) alive.push({ seed, init })
  }
  assert.equal(stats.alive, alive.length)
  assert.ok(stats.alive > 7 && stats.alive < 79)
  const retained = []
  for (let i = 0; i < 7; i++) {
    const { seed, init } = alive[Math.floor(((i + 0.5) * alive.length) / 7)]
    const first = f.row(i, name),
      twin = f.row(7 + i, name)
    retained.push(twin)
    near(first[12], init.size[0])
    assert.equal(first[15], init.frame)
    assert.equal(twin[15], Math.floor((mix(seed, 5) / 4294967296) * 15))
    near(first[3], 0.6 / init.life)
    near(twin[7], 0.55 / init.life)
    near(twin[0], first[0] + 0.4)
    match(twin.slice(1, 7), first.slice(1, 7))
    match(twin.slice(8, 10), [0, 1])
    match(twin.slice(12, 15), [first[12] * 2, first[13] / 2, first[14]])
    match(twin.slice(16, 20), first.slice(16, 20))
    const geometry = f.group(name).batch.mesh.geometry
    near(geometry.getAttribute('fxScale').getX(7 + i), 1 - twin[3])
    near(geometry.getAttribute('fxScale').getY(7 + i), 1 + 2 * twin[3])
    near(first[7], twin[7])
    near(twin[23], 0.6)
  }
  assert.equal(f.draw({ outputVisible: (_play, _layer, key) => key !== 'main' }).submitted, 7)
  for (let i = 0; i < 7; i++) assert.deepEqual(f.row(i, name), retained[i])
  assert.equal(f.draw({ outputVisible: () => false }).motionSamples, 0)
  f.draw()
  for (let i = 0; i < 7; i++) assert.deepEqual(f.row(i + 7, name), retained[i])
})

test('actual output centres drive view-union culling and a single rejection per logical particle', t => {
  const source = definition(),
    profile = source.layers.unit.settings
  delete source.data
  const dot = { material: 'Glass', shape: { kind: 'sprite' }, scale: 0.1 }
  profile.output = { ...dot, offset: [10, 0, 0] }
  profile.outputs = { back: { ...dot, offset: [-10, 0, 0] }, near: { ...dot, offset: [1, 0, 0] } }
  const f = setup(t, source, {}, { origin: [0, 0, -5] })
  f.player.update(0.1)
  const view = new T.PerspectiveCamera(70, 1, 0.1, 100)
  const side = view.clone()
  side.position.x = 10
  const options = { views: [view], quality: 'adaptive' }
  const live = f.draw(options)
  assert.equal(live.quality.drawn, 1)
  assert.equal(live.submitted, 3)
  options.outputVisible = (_play, _layer, key) => key !== 'near'
  const none = f.draw(options)
  assert.equal(none.quality.culled, 1)
  assert.equal(none.quality.requested, 1)
  assert.equal(none.visible, 0)
  const union = f.draw({ ...options, views: [view, side] })
  assert.equal(union.quality.drawn, 1)
  assert.equal(union.submitted, 2)
  assert.equal(union.motionSamples, 1)
})

test('a material field can sample the rotated centre while shared data is read once at the parent', t => {
  const source = definition(),
    profile = source.layers.unit.settings
  profile.outputs = {
    beacon: {
      shape: { kind: 'sprite' },
      material: 'Glass',
      offset: [0.5, 0, 0],
      pivot: [0.25, 0, 0],
      rotation: [0, 0, Math.PI / 2],
      gain: [
        [0, 0.2],
        [1, 1],
      ],
      bindings: {
        gain: { mul: [{ field: 'heat', at: { add: [{ particle: 'position' }, [0.5, 1.5, 0]] } }, 2] },
      },
    },
  }
  source.data.fields = { heat: 'float' }
  source.data.emitters.unit.outputs = { offset: [0, 1, 0], size: 2 }
  const dataInput = {
    fields: [{ field: 'heat', id: 'sun', position: [0.75, 1.5, 0], radius: 0.1, value: 0.75 }],
  }
  const f = setup(t, source, {}, { data: dataInput })
  assert.deepEqual(f.program.resources.fields, ['heat'])
  f.player.update(0.25)
  const frame = f.h.frame,
    data = frame.data
  const parents = []
  const stats = f.draw(
    {},
    {
      ...f.handle,
      frame: {
        ...frame,
        data: {
          ...data,
          particle(burst, index, pos) {
            parents.push(pos)
            return data.particle(burst, index, pos)
          },
        },
      },
    },
  )
  assert.equal(stats.motionSamples + stats.simulationSamples, 1)
  assert.equal(parents.length, 1)
  match(parents[0], [0.25, 0, 0])
  const batch = f.group('Glass | sprite').batch
  const center = Array.from(batch.data.slice(0, 3))
  match(center, [0.75, 1.5, 0])
  near(data.sample('heat', parents[0]), 0)
  near(data.sample('heat', center), 0.75)
  near(batch.data[16], 0.4)
  near(batch.sidecar.data[0], 1.5)
  assert.equal(stats.materialBindings.uploadedBytes, 4)
})

test('trails sharing a material stay disjoint through unequal tails, capacity, rewind and cleanup', t => {
  const f = setup(t)
  assert.equal(f.program.tracks.flight.lifeUs, 1600000)
  assert.deepEqual(f.program.bounds.flight, { batches: 1, particles: 1 })
  const pending = []
  for (let i = 0; i < 20; i++) {
    f.player.update(i ? 0.05 : 0)
    pending.push(f.h.frame)
    f.draw()
  }
  const stats = f.draw()
  assert.equal(stats.trails.submitted, 2)
  const geometry = f.fx.trails.meshes.get('Silk').geometry
  const pos = geometry.getAttribute('position'),
    idx = geometry.getIndex()
  const strip = geometry.getAttribute('stripTint')
  const colors = new Set()
  for (let i = 0; i < geometry.drawRange.count; i += 3) {
    const indices = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)]
    const variant = indices.map(n => (strip.getX(n) > 0.5 ? 'left' : 'right'))
    assert.equal(new Set(variant).size, 1)
    colors.add(variant[0])
    for (const n of indices) assert.ok(variant[0] === 'left' ? pos.getX(n) < 0.3 : pos.getX(n) > 0.7)
  }
  assert.equal(colors.size, 2)
  f.h.stop('drain')
  f.player.update(0.06)
  const tail = f.draw()
  assert.equal(tail.trailHeads, 0)
  assert.equal(tail.trails.retained, 2)
  f.player.update(0.3)
  assert.equal(f.draw().trails.retained, 1)
  f.player.update(0.29)
  assert.equal(f.draw().trails.histories, 0)
  assert.equal(f.player.activeCount, 0)
  for (const [index, expected] of [
    [10, 2],
    [11, 4],
    [4, 2],
  ]) {
    const rewind = f.draw({}, { ...f.handle, frame: pending[index] })
    assert.equal(rewind.trails.points, expected)
  }
  const off = f.draw({ outputVisible: () => false }, { ...f.handle, frame: pending[5] })
  assert.equal(off.trails.histories, 0)
  assert.equal(off.totalCalls, 0)
})

test('hidden histories give up their slot before a sibling is admitted, disposal is idempotent', t => {
  const f = setup(t, definition(), { maxTrails: 1 })
  f.player.update(0.1)
  assert.equal(f.draw().trails.clipped, 1)
  assert.equal(f.draw({ outputVisible: (_p, _l, key) => key !== 'silkL' }).trails.clipped, 0)
  const disposed = []
  f.fx.root.traverse(o => {
    if (!o.isMesh) return
    for (const item of [o.geometry, o.material]) item.addEventListener('dispose', () => disposed.push(item))
  })
  f.fx.dispose()
  f.fx.dispose()
  assert.equal(disposed.length, 8)
  assert.equal(new Set(disposed).size, 8)
  assert.equal(f.assets.disposed, false)
  assert.equal(f.fx.particles.groups.size, 0)
  assert.equal(f.fx.trails.meshes.size, 0)
})

test('all outputs are compiled, linked, frozen and validated at their JSON pointers', t => {
  const a = resources()
  t.after(() => a.dispose())
  const original = definition()
  const p = compileEffect(original, a.resources)
  assert.deepEqual(p.resources.materials, ['Glass', 'Shell', 'Silk'])
  assert.deepEqual(p.resources.meshes, ['Panel'])
  assert.ok(Object.isFrozen(p.layers.unit.settings.outputs.left.hinge.angle))
  original.layers.unit.settings.outputs.left.hinge.axis[1] = 0
  assert.equal(p.layers.unit.settings.outputs.left.hinge.axis[1], 1)
  const cases = [
    [s => (s.outputs = []), 'outputs'],
    [s => (s.outputs.main = s.output), 'outputs/main'],
    [s => (s.outputs['reserved/path'] = s.output), 'outputs/reserved~1path'],
    [s => (s.outputs.constructor = s.output), 'outputs/constructor'],
    [
      s => (s.outputs = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['extra' + i, s.output]))),
      'outputs',
    ],
    [s => (s.output.visible = 'yes'), 'output/visible'],
    [s => (s.output.gain = -1), 'output/gain'],
    [s => (s.output.pivot = [0, 0, 0]), 'output/pivot'],
    [s => (s.outputs.left.gain.attribute = 'void'), 'outputs/left/gain/attribute'],
    [s => (s.outputs.left.gain.scale = undefined), 'outputs/left/gain/scale'],
    [s => (s.outputs.left.hinge.axis = [0, 0, 0]), 'outputs/left/hinge/axis'],
    [
      s =>
        (s.outputs.left.hinge.angle = [
          [0, 0],
          [0, 1],
        ]),
      'outputs/left/hinge/angle/1/0',
    ],
    [s => (s.outputs.left.offset = [1, 2]), 'outputs/left/offset'],
    [s => (s.outputs.left.scale = [1, -1, 1]), 'outputs/left/scale/1'],
    [s => (s.outputs.left.rotation = [0, '90', 0]), 'outputs/left/rotation/1'],
    [s => (s.outputs.left.tint = [33, 0, 0]), 'outputs/left/tint/0'],
    [s => (s.outputs.left.shape.mesh = 'Missing'), 'outputs/left/shape/mesh'],
    [s => (s.outputs.left.material = 'Missing'), 'outputs/left/material'],
    [s => (s.outputs.left.space = 'local'), 'outputs/left/space'],
    [s => (s.outputs.silkR.atlas = { rows: 2, columns: 2, frame: 'random' }), 'outputs/silkR/atlas'],
  ]
  for (const [edit, suffix] of cases) {
    const d = definition()
    edit(d.layers.unit.settings)
    assert.throws(() => compileEffect(d, a.resources), { pointer: '/layers/unit/settings/' + suffix })
  }
  const bad = definition()
  bad.data.emitters.unit.attributes.pulse = { type: 'vec3', init: [0, 0, 0] }
  assert.throws(() => compileEffect(bad, a.resources), {
    pointer: '/layers/unit/settings/outputs/left/gain/attribute',
  })
})

test('a distributed path shares its world pose, tangent, scale and spacing without a second motion pass', t => {
  const source = definition()
  source.paths = { route: { kind: 'line', from: [1, 2, 0], to: [1, 2, -4] } }
  source.layers.unit.simulation = { path: { id: 'route', mode: 'distribute', stretchX: 1 } }
  source.timeline.flight.count = 3
  delete source.layers.unit.settings.motion.velocity
  const f = setup(t, source, { maxParticles: 3 }, { scale: 2 })
  f.handle.scale = 2
  f.player.update(0)
  f.player.update(0.25)
  const simulation = f.h.frame.simulation
  let reads = 0
  const play = {
    ...f.handle,
    frame: {
      ...f.h.frame,
      simulation: {
        ...simulation,
        particle(b, i) {
          reads++
          return simulation.particle(b, i)
        },
      },
    },
  }
  const stats = f.draw({}, play)
  assert.equal(reads, 3)
  assert.equal(stats.simulationSamples, 3)
  assert.equal(stats.motionSamples, 0)
  assert.equal(stats.submitted, 18)
  assert.equal(stats.trailHeads, 6)
  assert.equal(stats.quality.drawn, 3)
  const b = f.h.frame.bursts[0]
  for (let i = 0; i < 3; i++) {
    const pose = simulation.particle(b, i)
    const row = f.row(i)
    assert.equal(f.h.frame.data.particle(b, i, pose.position).id, pose.id)
    match(row.slice(0, 3), [1, 2, -2 * i])
    match(row.slice(8, 12), pose.rotation)
    match(row.slice(12, 15), [1, 1.4, 0.2])
    match(f.row(i + 3).slice(0, 3), [1 + Math.SQRT1_2, 2.36, -2 * i + 0.3 + Math.SQRT1_2])
  }
})

test('contact kills remove all head instances, expire linked trails and fade an independent tail', t => {
  const source = definition()
  source.surfaces = { floor: { kind: 'plane', origin: [0, 0, 0], normal: [0, 1, 0] } }
  source.layers.unit.simulation = { contact: { surface: 'floor', response: 'kill' } }
  source.layers.unit.settings.motion.velocity.linear = [1, -2, 0]
  source.layers.unit.settings.outputs.silkL.shape.dieWithParticles = true
  const f = setup(t, source, {}, { origin: [0, 0.2, 0] })
  f.player.update(0)
  f.draw()
  f.player.update(0.05)
  assert.equal(f.draw().trails.submitted, 2)
  f.player.update(0.08)
  const dead = f.draw()
  const event = f.h.frame.simulation.events[0]
  assert.equal(event.kind, 'contact')
  near(event.time, 0.1)
  assert.equal(dead.submitted, 0)
  assert.equal(dead.trailHeads, 0)
  assert.equal(dead.trails.histories, 1)
  assert.equal(dead.trails.retained, 1)
  const tint = f.fx.trails.meshes.get('Silk').geometry.getAttribute('stripTint')
  near(tint.getW(0), 1 - (0.13 - event.time) / 0.6)
  f.player.update(0.6)
  assert.equal(f.draw().trails.histories, 0)
})

test('restoring the earlier same-material trail restores its transparent draw order', t => {
  const f = setup(t)
  for (let i = 0; i < 6; i++) {
    f.player.update(0.05)
    const stats = f.draw({ outputVisible: (_p, _l, name) => i !== 2 || name !== 'silkL' })
    if (i === 2) assert.equal(stats.trails.histories, 1)
    if (i === 1 || i >= 4) {
      const geometry = f.fx.trails.meshes.get('Silk').geometry
      const colors = geometry.getAttribute('stripTint'),
        index = geometry.getIndex()
      assert.ok(colors.getX(index.getX(0)) > 0.9)
      assert.ok(colors.getX(index.getX(geometry.drawRange.count - 1)) < 0.3)
    }
  }
})

test('only the data layer uses host poses, sibling grants remain deferred and birth publishes once', t => {
  const source = definition()
  source.data.channels = { birth: { fields: { at: 'vec3' }, capacity: 8, lifetime: 3, overflow: 'error' } }
  source.data.emitters.unit.publish = { channel: 'birth', data: { at: { particle: 'position' } } }
  const extra = structuredClone(source.layers.unit)
  const simple = { shape: { kind: 'sprite' }, material: 'Glass', scale: 0.15 }
  extra.settings.output = simple
  extra.settings.outputs = { sibling: { ...simple, offset: [0.1, 0, 0] } }
  source.layers.cloud = extra
  source.timeline.cloud = { kind: 'burst', layer: 'cloud', count: 300 }
  const f = setup(t, source, { maxParticles: 6 }, { origin: [0, 0, -10] })
  f.player.update(0.1)
  const view = new T.PerspectiveCamera(70, 1, 0.1, 100)
  const frame = f.h.frame,
    data = frame.data
  const reads = []
  const spy = {
    ...f.handle,
    frame: {
      ...frame,
      data: {
        ...data,
        particle(...args) {
          reads.push(args[0].layer)
          return data.particle(...args)
        },
      },
    },
  }
  const stats = f.draw({ quality: 'adaptive', views: [view] }, spy)
  assert.equal(stats.coarseVisible, 300)
  assert.equal(stats.simulationSamples, 1)
  assert.equal(stats.motionSamples, 5)
  assert.equal(stats.submitted, 16)
  assert.deepEqual(reads, ['unit'])
  for (let i = 0; i < 4; i++) f.draw({ budget: i, outputVisible: (_p, _l, name) => name !== 'left' })
  assert.equal(f.h.data.stats.published, 1)
  const rows = f.h.data.read('birth')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, frame.simulation.particle(frame.bursts[0], 0).id)
  match(rows[0].data.at, [0, 0, -10])
})

test('cycle wrapping drives the same output phase and step-start sampling on simulated and analytic poses', t => {
  const d = definition(),
    profile = d.layers.unit.settings
  delete profile.motion.velocity
  profile.motion.sweep = {
    kind: 'stream',
    length: 3,
    turns: 0.7,
    expand: 0.2,
    wobble: 0.03,
    cycle: { period: [0.2, 0.2], repeat: true },
  }
  profile.outputs.right.bindings = {
    gain: {
      curve: [
        [0, 0],
        [1, 1],
      ],
      sample: 'stepStart',
    },
  }
  const analytic = setup(t, d)
  d.layers.unit.simulation = {}
  const simulated = setup(t, d)
  let previous = -1,
    wraps = 0
  for (let i = 0; i < 19; i++) {
    for (const f of [analytic, simulated]) {
      f.player.update(i ? 0.05 : 0)
      const stats = f.draw()
      assert.equal(stats.motionSamples, f === analytic ? 1 : 0)
      assert.equal(stats.simulationSamples, f === simulated ? 1 : 0)
    }
    for (const j of [0, 1, 2]) match(simulated.row(j), analytic.row(j))
    const row = simulated.row(2)
    near(row[7], Math.max(0, row[3] - 0.25))
    if (row[3] < previous) wraps++
    previous = row[3]
  }
  assert.ok(wraps >= 4)
})

test('a wake uses the historical world anchor once, even when the current anchor left every view', t => {
  const d = definition(),
    profile = d.layers.unit.settings
  delete d.data
  delete profile.motion.velocity
  profile.motion.sweep = { kind: 'wake', wobble: 0 }
  profile.outputs = { wing: { ...profile.output, offset: [0.5, 0, 0] } }
  d.bindings = { body: { type: 'point3', space: 'world', missing: 'freeze' } }
  d.layers.unit.inputs = { position: { binding: 'body' } }
  let pos = [0, 0, -5]
  const f = setup(t, d, {}, { bindings: { body: () => pos } })
  f.handle.scale = 2
  const view = new T.PerspectiveCamera(70, 1, 0.1, 100)
  f.player.update(0)
  pos = [30, 0, -5]
  f.player.update(0.2)
  const stats = f.draw({ views: [view], quality: 'adaptive' })
  assert.equal(stats.preciseTests, 1)
  assert.equal(stats.motionSamples, 1)
  assert.equal(stats.visible, 1)
  assert.equal(stats.submitted, 2)
  match(f.row(0).slice(0, 3), [0, 0, -5])
  match(f.row(1).slice(0, 3), [1, 0, -5])
  match(f.row(0).slice(4, 7), [0, 0, 0])
  profile.motion.sweep.cycle = { period: [0.15, 0.15], repeat: true }
  pos = [0, 0, -5]
  const repeat = setup(t, d, {}, { bindings: { body: () => pos } })
  repeat.player.update(0)
  pos = [30, 0, -5]
  repeat.player.update(0.2)
  repeat.draw()
  const row = repeat.row(0)
  near(row[0], 30 * (1 - (row[3] * 0.15) / 0.2), 3e-6)
  near(repeat.row(1)[0], row[0] + 0.5, 3e-6)
})

function basic(count = 1) {
  const d = definition(),
    profile = d.layers.unit.settings
  delete d.data
  delete profile.outputs
  delete profile.importance
  profile.output = { material: 'Glass', shape: { kind: 'sprite' } }
  d.timeline.flight.count = count
  return d
}
function attach(d) {
  d.bindings = { joint: { type: 'point3', space: 'world', missing: 'freeze' } }
  d.layers.unit.inputs = { position: { binding: 'joint' } }
}
function fakeRenderer() {
  const limits = {
    maxBufferSize: 268435456,
    maxStorageBufferBindingSize: 134217728,
    maxStorageBuffersPerShaderStage: 8,
    maxComputeWorkgroupsPerDimension: 65535,
    maxComputeWorkgroupSizeX: 256,
    maxComputeInvocationsPerWorkgroup: 256,
    maxSampledTexturesPerShaderStage: 16,
    maxTextureDimension2D: 8192,
    maxVertexAttributes: 16,
    maxVertexBuffers: 8,
    maxVertexBufferArrayStride: 2048,
  }
  return {
    initialized: true,
    backend: { isWebGPUBackend: true, device: { limits } },
    calls: [],
    compute(node) {
      this.calls.push(node.name)
    },
  }
}

test('a failed resize or later sibling write forces CPU and field uploads on identical-clock retry', t => {
  const d = basic(5),
    p = d.layers.unit.settings
  p.output.opacity = [
    [0, 0],
    [1, 1],
  ]
  p.output.bindings = { gain: { field: 'lamp' } }
  p.outputs = {
    bad: { material: 'Shell', shape: { kind: 'sprite' }, gain: { attribute: 'power', base: 0, scale: 1000 } },
  }
  d.data = {
    fields: { lamp: 'float' },
    emitters: { unit: { attributes: { power: { type: 'float', init: 1e38 } } } },
  }
  const data = { fields: [{ id: 'sun', field: 'lamp', position: [0, 0, 0], radius: 2, value: 1 }] }
  const hide = { outputVisible: (_p, _l, k) => k !== 'bad' }
  for (const mode of ['cpu', 'vertex']) {
    const f = setup(t, d, { maxParticles: 5, mode }, { data })
    f.player.update(0.1)
    const group = f.group('Glass | sprite'),
      other = f.group('Shell | sprite')
    const resize = other.batch.resize
    other.batch.resize = () => {
      throw Error('allocation interrupted')
    }
    assert.throws(() => f.draw(), /allocation interrupted/)
    assert.equal(group.count, 0)
    assert.equal(group.batch.mesh.visible, false)
    other.batch.resize = resize
    assert.equal(f.draw(hide).submitted, 5)
    f.player.update(0.4)
    for (let i = 0; i < 20; i++) {
      assert.throws(() => f.draw(), /Particle gain exceeds/)
      assert.equal(group.batch.mesh.visible, false)
      assert.equal(group.batch.uploadedBytes, 0)
    }
    const stats = f.draw(hide)
    assert.equal(stats.submitted, 5)
    assert.equal(group.batch.uploadedBytes, 5 * 96)
    if (mode === 'cpu') near(group.batch.mesh.geometry.getAttribute('fxScale').getX(0), 0.5)
    assert.equal(stats.materialBindings.hostInstances, 5)
    assert.equal(stats.materialBindings.uploadedBytes, 20)
    assert.equal(group.batch.sidecar.components, 1)
    match(group.batch.sidecar.data.slice(0, 5), [0.75, 0.75, 0.75, 0.75, 0.75])
    near(group.batch.data[23], 0.5)
    assert.equal(f.draw(hide).materialBindings.uploadedBytes, 0)
  }
})

test('a rejected resident dispatch or sibling frees its launch and reconstructs persistent ticks on retry', t => {
  const d = basic(256),
    renderer = fakeRenderer()
  d.layers.unit.settings.motion.limit = { speed: 5, dampen: 0.1, drag: 0.8, bySize: false, bySpeed: false }
  const extra = (d.layers.hot = structuredClone(d.layers.unit))
  extra.settings.output.gain = { attribute: 'heat', base: 0, scale: 1000 }
  d.timeline.hot = { kind: 'burst', layer: 'hot', count: 1 }
  d.data = { emitters: { hot: { attributes: { heat: { type: 'float', init: 1e38 } } } } }
  const f = setup(t, d, { mode: 'compute', maxParticles: 257, renderer })
  const hide = { visible: (_p, k) => k !== 'hot', step: 0.01 }
  f.player.update(0.1)
  for (let i = 0; i < 5; i++)
    assert.throws(() => f.draw({ step: 0.01 }, { ...f.handle, id: 'failed' + i }), /gain exceeds/)
  assert.equal(renderer.calls.length, 5)
  const compute = renderer.compute
  renderer.compute = () => {
    throw Error('dispatch rejected')
  }
  assert.throws(() => f.draw(hide), /dispatch rejected/)
  renderer.compute = compute
  const { gpu } = f.draw(hide)
  assert.equal(gpu.retired, 0)
  assert.equal(gpu.bursts, 1)
  assert.equal(gpu.persistent, 256)
  assert.equal(gpu.stateSteps, 10)
  assert.equal(gpu.stateResets, 1)
  assert.equal(f.draw(hide).gpu.stateSteps, 0)
})

test('only active mesh outputs promote inferred priority, adaptive fallback counts logical grants', t => {
  const d = basic(256),
    settings = d.layers.unit.settings
  settings.outputs = { panel: { material: 'Shell', shape: { kind: 'mesh', mesh: 'Panel' }, visible: false } }
  const renderer = fakeRenderer()
  const fx = () => setup(t, d, { mode: 'compute', maxParticles: 256, renderer }, { origin: [0, 0, -60] })
  const hidden = fx()
  settings.outputs.panel.visible = true
  const shown = fx()
  const view = new T.PerspectiveCamera(60, 1, 0.1, 100)
  const quality = { quality: 'adaptive', views: [view] }
  for (const f of [hidden, shown]) {
    f.player.update(0.1)
    const stats = f.draw({ ...quality, outputVisible: (_p, _l, k) => f === hidden || k === 'main' })
    assert.equal(stats.quality.byKind.particles.primary, 0)
    assert.equal(stats.visible, 64)
    assert.equal(stats.submitted, 64)
    assert.deepEqual(stats.gpu.fallbacks, { 'Adaptive quality requires a partial burst': 64 })
  }
  const full = shown.draw(quality)
  assert.equal(full.quality.byKind.particles.primary, 256)
  assert.equal(full.submitted, 512)
  assert.equal(full.gpu.particles, 256)
  const force = basic(256)
  force.layers.unit.settings.motion.limit = {
    speed: 5,
    dampen: 0.1,
    drag: 0.8,
    bySize: false,
    bySpeed: false,
  }
  const f = setup(t, force, { mode: 'compute', maxParticles: 256, renderer }, { origin: [0, 0, -10] })
  f.player.update(0.1)
  const precise = f.draw(quality)
  assert.equal(precise.motionSamples, 256)
  assert.deepEqual(precise.gpu.fallbacks, { 'Adaptive quality requires per-particle motion': 256 })
})

function meshColumn(row, k) {
  if (row[11] === 2) return new T.Vector3().fromArray(row, [4, 8, 12][k])
  return new T.Vector3().setComponent(k, row[12 + k]).applyQuaternion(new T.Quaternion().fromArray(row, 8))
}

test('rotated host axes preserve each animated hinge root for analytical and sampled world poses', t => {
  const d = definition(),
    profile = d.layers.unit.settings
  attach(d)
  profile.motion.startRotation[2] = [0.38, 0.38]
  const playQ = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -0.2)
  const bindings = [
    { position: [0.3, 0.2, 0], scale: [2, 1, 0.75] },
    {
      position: [0.3, 0.2, 0],
      basis: [
        [2, 0.5, 0],
        [1, 1, 0],
        [0, 0.4, 0.75],
      ],
    },
    { position: [0.3, 0.2, 0], scale: [-2, 1, 0] },
  ]
  for (const joint of bindings) {
    const options = { bindings: { joint }, scale: 1.5, quaternion: playQ.toArray() }
    const frame = joint.basis
      ? new T.Matrix3().fromArray(joint.basis.flat())
      : new T.Matrix3().set(joint.scale[0], 0, 0, 0, joint.scale[1], 0, 0, 0, joint.scale[2])
    const world = v =>
      v
        .applyMatrix3(frame)
        .multiplyScalar(1.5)
        .applyQuaternion(playQ)
        .add(new T.Vector3().fromArray(joint.position))
        .toArray()
    delete d.layers.unit.simulation
    const analytic = setup(t, d, {}, options)
    d.layers.unit.simulation = {}
    const simulated = setup(t, d, {}, options)
    for (const f of [analytic, simulated])
      Object.assign(f.handle, { scale: options.scale, quaternion: options.quaternion })
    for (let i = 0; i <= 10; i++) {
      for (const f of [analytic, simulated]) {
        f.player.update(i ? 0.05 : 0)
        f.draw()
        const center = new T.Vector3(i * 0.05, 0, 0)
        match(f.row(0).slice(0, 3), world(center.clone()))
        for (const [j, sign] of [
          [1, -1],
          [2, 1],
        ]) {
          const row = f.row(j)
          const root = meshColumn(row, 0)
            .multiplyScalar(-sign * 0.5)
            .add(new T.Vector3().fromArray(row))
          const expected = new T.Vector3(sign * 0.15, 0.18, 0).applyAxisAngle(new T.Vector3(0, 0, 1), 0.38)
          match(root.toArray(), world(expected.add(center)))
        }
      }
      const pose = simulated.h.frame.simulation.particle(simulated.h.frame.bursts[0], 0)
      assert.ok(Object.isFrozen(pose.frame))
      for (let j = 0; j < 3; j++) match(analytic.row(j), simulated.row(j))
    }
  }
})

test('stretched directions turn before parent shear, collapsed axes keep the launch direction', t => {
  const d = basic(),
    p = d.layers.unit.settings
  attach(d)
  p.output.shape = { kind: 'stretched', length: 1, speed: 0.1 }
  p.outputs = { normal: { ...p.output, rotation: [0, 0, Math.PI / 2] } }
  for (const [basis, forward, turn] of [
    [
      [
        [2, 0.2, 0],
        [1, 1, 0],
        [0, 0, 1],
      ],
      [2, 0.2, 0],
      [1, 1, 0],
    ],
    [
      [
        [0, 0, 0],
        [0, 3, 0],
        [0, 0, 2],
      ],
      [0, 0, 0],
      [0, 3, 0],
    ],
  ]) {
    for (const simulated of [false, true]) {
      if (simulated) d.layers.unit.simulation = {}
      else delete d.layers.unit.simulation
      const f = setup(t, d, {}, { bindings: { joint: { position: [0, 0, 0], basis } } })
      f.player.update(0.2)
      f.draw()
      const a = f.row(0, 'Glass | stretched'),
        b = f.row(1, 'Glass | stretched')
      match(a.slice(4, 7), forward)
      match(b.slice(4, 7), turn)
      near(a[12], Math.hypot(...forward))
      near(b[12], Math.hypot(...turn))
    }
  }
})

test('the shear bound encloses a diagonal near the view, while uniform matrix bindings stay resident', t => {
  const d = basic(256),
    profile = d.layers.unit.settings
  attach(d)
  profile.output.offset = [-0.75, -0.75, 0]
  profile.output.scale = 0.01
  const renderer = fakeRenderer()
  const plain = {
    position: [0, 0, -5],
    scale: [2, 2, 2],
    basis: [
      [2, 0, 0],
      [0, 2, 0],
      [0, 0, 2],
    ],
  }
  let joint = plain
  const f = setup(
    t,
    d,
    { mode: 'compute', renderer, maxParticles: 256 },
    { bindings: { joint: () => joint } },
  )
  f.player.update(0)
  assert.equal(f.draw().gpu.particles, 256)
  joint = {
    position: [30, 0, -5],
    basis: [
      [20, 0, 0],
      [20, 0.1, 0],
      [0, 0, 1],
    ],
  }
  f.player.update(0)
  const stats = f.draw({ quality: 'adaptive', views: [new T.PerspectiveCamera(60, 1, 0.1, 100)] })
  assert.equal(stats.visible, 256)
  assert.equal(stats.preciseTests, 256)
  assert.equal(stats.gpu.particles, 0)
  assert.deepEqual(stats.gpu.fallbacks, { 'Host pose has shear or a non-TRS basis': 256 })
  match(f.row(0, 'Glass | sprite').slice(0, 3), [0, -0.075, -5])
  joint = { position: [0, 0, -5], scale: [2, 1, 1] }
  f.player.update(0)
  assert.deepEqual(f.draw().gpu.fallbacks, { 'Host pose uses nonuniform scale': 256 })
  joint = { position: [0, 0, -5], scale: [-1, 1, 1] }
  f.player.update(0)
  assert.deepEqual(f.draw().gpu.fallbacks, { 'Host pose has reflected or collapsed axes': 256 })
  joint = plain
  f.player.update(0)
  assert.equal(f.draw().gpu.particles, 256)
})

test('local trail points follow a changed host matrix, including a collapsed axis', t => {
  const d = basic(),
    p = d.layers.unit.settings
  attach(d)
  p.output = definition().layers.unit.settings.outputs.silkR
  p.output.offset = [0, 0.5, 0]
  p.output.shape.space = 'local'
  let joint = {
    position: [0, 0, 0],
    basis: [
      [2, 1, 0],
      [1, 2, 0],
      [0, 0, 0],
    ],
  }
  const f = setup(t, d, {}, { bindings: { joint: () => joint } })
  f.player.update(0)
  f.draw()
  f.player.update(0.1)
  assert.equal(f.draw().trails.points, 2)
  joint = {
    position: [2, 3, -1],
    basis: [
      [2, 0.5, 0],
      [-1, 3, 0.5],
      [0, 0, 1],
    ],
  }
  f.player.update(0.1)
  const stats = f.draw()
  assert.equal(stats.trails.points, 3)
  assert.equal(stats.trails.submitted, 1)
  const pos = f.fx.trails.meshes.get('Silk').geometry.getAttribute('position')
  for (let i = 0; i < 3; i++)
    match(new T.Vector3().fromBufferAttribute(pos, 2 * i).toArray(), [1.5 + 0.2 * i, 4.5 + 0.05 * i, -0.75])
})

test('a rejected mask cannot discard an existing strip, successful retry reuses the same history', t => {
  const d = definition(),
    p = d.layers.unit.settings
  d.data.emitters.unit.attributes.overflow = { type: 'float', init: 1e38 }
  p.outputs.bad = {
    material: 'Shell',
    shape: { kind: 'sprite' },
    gain: { attribute: 'overflow', base: 0, scale: 1000 },
  }
  const f = setup(t, d)
  const hideBad = { outputVisible: (_p, _l, k) => k !== 'bad' }
  f.player.update(0)
  f.draw(hideBad)
  f.player.update(0.1)
  assert.equal(f.draw(hideBad).trails.points, 4)
  f.player.update(0.1)
  assert.throws(() => f.draw({ outputVisible: (_p, _l, k) => !k.startsWith('silk') }), /gain exceeds/)
  const stats = f.draw(hideBad)
  assert.equal(stats.trails.submitted, 2)
  assert.equal(stats.trails.points, 6)
  assert.equal(f.draw(hideBad).trails.points, 6)
})

test('zero full-quality grants with a camera skip motion and preserve variable lifetime accounting', t => {
  const d = basic(512)
  d.layers.unit.settings.lifetime = [0.2, 0.8]
  const f = setup(t, d, { maxParticles: 512 }, { origin: [0, 0, -5] })
  f.player.update(0.5)
  const views = [new T.PerspectiveCamera(60, 1, 0.1, 100)]
  const hidden = f.draw({ views, budget: 0 })
  assert.equal(hidden.visible, 0)
  assert.equal(hidden.motionSamples, 0)
  assert.ok(hidden.alive > 0 && hidden.alive < 512)
  const shown = f.draw({ views })
  assert.equal(shown.alive, hidden.alive)
  assert.equal(shown.submitted, hidden.alive)
})
