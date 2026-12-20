import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { float } from 'three/tsl'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { clip, describe, particleRuns, resolveDefaults } from '../../src/webgpu/bindings/layout.ts'
import { atlas } from '../../src/webgpu/bindings/atlas.ts'
import { definition, dynamic, probe, program } from './fixture.ts'

function setup(t, source, { programs = [program()], options = {}, input = {} } = {}) {
  const box = new T.BoxGeometry(),
    assets = createProgramResources(programs, new Map([['Panel', box]]))
  const player = new VfxPlayer()
  let fx
  t.after(() => {
    player.dispose()
    fx?.dispose()
    assets.dispose()
    box.dispose()
  })
  const compiled = compileEffect(source, assets.resources)
  fx = createRenderer(assets, [compiled], { mode: 'cpu', ...options })
  const play = player.play(compiled, input)
  const first = {
    id: 'first',
    program: compiled,
    get frame() {
      return play.frame
    },
  }
  const draw = (args = {}, plays = [first]) => fx.draw(plays, { clock: 35, step: 0.01, ...args })
  const batches = () => Array.from(fx.particles.groups.values(), g => g.batch)
  const batch = () => batches()[0]
  return { player, play, fx, first, batches, batch, draw, compiled }
}
function near(row, expected, eps = 1e-6) {
  assert.equal(row.length, expected.length)
  for (const [i, v] of expected.entries())
    assert.ok(Math.abs(row[i] - v) <= eps, row[i] + ' vs ' + v + ' at ' + i)
}
const only = name => ({ outputVisible: (_p, _l, k) => k === name })

test('explicit HDR color ranges survive uniform packing, sibling defaults and dynamic input clipping', t => {
  const source = program(),
    port = source.spec.parameters.color
  port.max = 4
  port.default = [3.5, 2, 1]
  const fixed = describe(source, { material: 'Probe', bindings: { color: [3.5, 2, 1] } })
  const empty = describe(source, { material: 'Probe' })
  const layouts = resolveDefaults([fixed, empty])
  assert.deepEqual(layouts[1].inputs[0].values, port.default)
  const table = atlas({ first: 0, layouts }, 8192)
  t.after(() => table.dispose())
  const { fragment } = table.graph(float(0), float(0))
  near(
    fragment.color.nodes.map(n => n.value),
    port.default,
  )
  const d = dynamic()
  d.params.wash.default = [3, 0.5, 5]
  d.data.emitters.unit.attributes.shade.init = [-1, 2.5, 7]
  const f = setup(t, d, { programs: [source] })
  f.player.update(0.125)
  f.draw()
  const { data } = f.batch().sidecar
  near(data.slice(2, 5), [3, 0.5, 4])
  near(data.slice(7, 10), [0, 2.5, 4])
  f.play.setParameter('wash', [1.5, 4, 2])
  f.player.update(0)
  f.draw()
  near(data.slice(2, 5), [1.5, 4, 2])
})

test('color bounds default independently and explicit signed values remain available', () => {
  const source = program(),
    port = source.spec.parameters.color
  const sample = () => {
    const {
      inputs: [p],
    } = describe(source, { material: 'Probe', bindings: { color: { attribute: 'shade' } } })
    return [-2, -0.25, 0.5, 2, 5].map(v => clip(v, p))
  }
  delete port.min
  delete port.max
  assert.deepEqual(sample(), [0, 0, 0.5, 1, 1])
  port.max = 4
  assert.deepEqual(sample(), [0, 0, 0.5, 2, 4])
  port.min = -1
  assert.deepEqual(sample(), [-1, -0.25, 0.5, 2, 4])
  delete port.max
  assert.deepEqual(sample(), [-1, -0.25, 0.5, 1, 1])
})

test('author values, normalized curves and step phase use one program, queue and lookup rows', t => {
  const a = probe(),
    b = probe()
  b.bindings = { phase: 0.6, color: [0.9, 0.5, 0.1], amount: 0.8, height: 0.1 }
  const d = definition(20, a, { second: b })
  d.timeline.shot.start = 0.15
  const f = setup(t, d)
  f.player.update(0.45)
  const stats = f.draw(),
    batch = f.batch()
  assert.equal(f.batches().length, 1)
  assert.equal(batch.sidecar, undefined)
  assert.equal(batch.mesh.renderOrder, 3230)
  const m = batch.mesh.material
  assert.equal(m.side, T.DoubleSide)
  assert.equal(m.depthWrite, false)
  assert.deepEqual(
    [m.blendSrc, m.blendDst, m.blendSrcAlpha, m.blendDstAlpha],
    [T.SrcAlphaFactor, T.OneMinusSrcAlphaFactor, T.OneFactor, T.OneMinusSrcAlphaFactor],
  )
  assert.equal(stats.calls, 1)
  assert.equal(stats.materialBindings.instances, 40)
  assert.ok(stats.materialBindings.tableBytes > 0)
  assert.equal(stats.materialBindings.poolBytes, 0)
  assert.deepEqual(
    stats.batches[0].outputs.map(o => [o.first, o.drawn]),
    [
      [0, 20],
      [20, 20],
    ],
  )
  for (let i = 0; i < 40; i++) {
    near(
      [batch.data[24 * i + 3], batch.data[24 * i + 7], batch.data[24 * i + 20], batch.data[24 * i + 23]],
      [0.3, 0.29, i < 20 ? 0 : 4, 0.45],
    )
  }
  const second = batch.data.slice(20 * 24, 40 * 24)
  f.draw(only('second'))
  assert.deepEqual(batch.data.slice(0, 20 * 24), second)
})

test('defaults, literal and param with the same key never leak into each other', t => {
  const a = probe()
  a.bindings = { amount: 0.2 }
  const d = definition(1, a, {
    empty: { material: 'Probe', shape: { kind: 'sprite' } },
    live: { ...a, bindings: { amount: { param: 'factor' } } },
  })
  d.params = { factor: { read: 'live', type: 'float', unit: 'ratio', range: [0, 1], default: 0.8 } }
  const f = setup(t, d)
  f.player.update(0.3)
  const stats = f.draw(),
    [fixed, live] = f.batches()
  assert.equal(stats.materialBindings.groups, 2)
  assert.equal(stats.materialBindings.bytes, 4)
  assert.equal(fixed.sidecar, undefined)
  assert.equal(fixed.bindingBytes, 2 * 17 * 16)
  assert.equal(live.bindingBytes, 0)
  assert.equal(fixed.mesh.geometry.instanceCount, 2)
  assert.equal(fixed.data[20], 0)
  assert.equal(fixed.data[44], 4)
  assert.notEqual(fixed.mesh.material, live.mesh.material)
  near(live.sidecar.data.slice(0, 1), [0.8])
  f.play.setParameter('factor', 0.1)
  f.player.update(0)
  const changed = f.draw()
  assert.equal(changed.uploadedBytes, 0)
  assert.equal(changed.materialBindings.uploadedBytes, 4)
  near(live.sidecar.data.slice(0, 1), [0.1])
  assert.equal(f.draw().materialBindings.uploadedBytes, 0)
})

test('current and stepStart curves share a pool and clamp the first step to birth', t => {
  const early = probe(),
    late = probe()
  early.bindings.amount.sample = 'stepStart'
  late.bindings.amount.sample = 'current'
  const d = definition(3, early, { late })
  d.layers.unit.settings.lifetime = 0.5
  const f = setup(t, d)
  f.player.update(0.01)
  const stats = f.draw({ step: 0.05 }),
    batch = f.batch()
  assert.equal(stats.calls, 1)
  assert.equal(stats.materialBindings.tableBytes, 2 * 17 * 16)
  assert.equal(stats.materialBindings.poolBytes, 0)
  for (let i = 0; i < 6; i++) near([batch.data[24 * i + 3], batch.data[24 * i + 7]], [0.02, 0])
  f.player.update(0.15)
  f.draw({ step: 0.05 })
  for (let i = 0; i < 6; i++) near([batch.data[24 * i + 3], batch.data[24 * i + 7]], [0.32, 0.22])
  f.draw({ step: 0 })
  for (let i = 0; i < 6; i++) near([batch.data[24 * i + 3], batch.data[24 * i + 7]], [0.32, 0.32])
})

test('unbound instances share by shape with no material attributes, texture or extra upload', t => {
  const output = { material: 'Probe', shape: { kind: 'sprite' } }
  const d = definition(200, output, {
    other: { ...output, shape: { kind: 'mesh', mesh: 'Panel' } },
    same: { ...output },
  })
  const f = setup(t, d)
  f.player.update(0.2)
  const stats = f.draw()
  assert.equal(stats.calls, 2)
  assert.deepEqual(stats.materialBindings, {
    groups: 2,
    instances: 600,
    hostInstances: 0,
    bytes: 0,
    uploadedBytes: 0,
    poolBytes: 0,
    tableBytes: 0,
  })
  for (const batch of f.batches()) {
    assert.equal(batch.sidecar, undefined)
    assert.equal(batch.mesh.geometry.hasAttribute('fxMaterial0'), false)
    assert.equal(batch.mesh.geometry.hasAttribute('fxParameters'), false)
  }
  assert.equal(f.draw().uploadedBytes, 0)
})

test('material field expressions share logical particle values across outputs', t => {
  const a = probe(),
    b = probe()
  a.bindings = { amount: { field: 'heat' }, color: { field: 'light' } }
  b.bindings = { amount: { mul: [{ field: 'heat' }, 0.5] }, color: { field: 'light' } }
  b.offset = [2, 0, 0]
  const d = definition(1, a, { other: b })
  d.data = { fields: { heat: 'float', light: 'vec3' } }
  const data = {
    fields: [
      { id: 'spot', field: 'heat', value: 0.8, position: [0, 0, 0], radius: 0.5 },
      { id: 'lamp', field: 'light', value: [0.1, 2, 0.25], position: [0, 0, 0], radius: 0.5 },
    ],
  }
  const f = setup(t, d, { input: { data } })
  f.player.update(0)
  const stats = f.draw(),
    batch = f.batch()
  assert.equal(stats.calls, 1)
  assert.equal(stats.materialBindings.bytes, 32)
  near(batch.sidecar.data.slice(0, 8), [0.8, 0.1, 1, 0.25, 0.4, 0.1, 1, 0.25])
  near([batch.data[23], batch.data[47]], [0, 0])
  f.player.update(0.1)
  f.draw()
  near([batch.data[23], batch.data[47]], [0.1, 0.1])
})

test('a five-component stream tracks compacted sibling rows through masks and partial grants', t => {
  const d = dynamic(19)
  d.data.emitters.unit.attributes.shade.init = { vec3: [{ mul: [{ particle: 'index' }, 0.1] }, -0.2, 0.4] }
  const f = setup(t, d, { options: { maxParticles: 7 } })
  f.player.update(0.4)
  const { data } = f.play.frame
  const reads = []
  const frame = {
    ...f.play.frame,
    data: {
      ...data,
      particle(burst, index, pos) {
        reads.push(index)
        return data.particle(burst, index, pos)
      },
    },
  }
  const stats = f.draw({}, [{ ...f.first, frame }])
  const indices = Array.from({ length: 7 }, (_, i) => Math.floor(((i + 0.5) * 19) / 7))
  assert.deepEqual(reads, indices)
  assert.equal(stats.motionSamples, 7)
  assert.equal(stats.materialBindings.hostInstances, 14)
  assert.equal(stats.materialBindings.bytes, 14 * 20)
  assert.equal(stats.materialBindings.uploadedBytes, 14 * 20)
  const { sidecar, mesh } = f.batch()
  assert.equal(sidecar.components, 5)
  assert.equal(mesh.geometry.getAttribute('fxMaterial0').data, mesh.geometry.getAttribute('fxMaterial1').data)
  assert.equal(mesh.geometry.getAttribute('fxMaterial1').itemSize, 1)
  for (const [i, id] of indices.entries()) {
    near(sidecar.data.slice(i * 5, i * 5 + 5), [0.25, 0.4, 1, 0.8, 0.6])
    near(sidecar.data.slice((i + 7) * 5, (i + 8) * 5), [0.4, 0.25, Math.min(1, id * 0.1), 0, 0.4])
  }
  const sibling = sidecar.data.slice(35, 70)
  f.draw(only('twin'))
  assert.deepEqual(sidecar.data.slice(0, 35), sibling)
  assert.equal(f.draw(only('twin')).materialBindings.uploadedBytes, 0)
  f.draw()
  assert.deepEqual(sidecar.data.slice(35, 70), sibling)
})

test('dynamic streams reject missing, reordered and incompatible rows before a successful retry', t => {
  const d = dynamic(3),
    f = setup(t, d)
  const stream = f.batch().sidecar,
    layout = describe(f.batch().program, d.layers.unit.settings.output)
  const params = { level: 0.25, wash: [0.1, 0.2, 0.3] },
    data = { bias: 0.2 }
  assert.throws(() => stream.write(1, layout, params, data), /Out-of-order/)
  assert.throws(() => stream.write(0, describe(f.batch().program, probe()), params, data), /Mismatched/)
  assert.throws(() => stream.commit(1), /Incomplete/)
  stream.write(0, layout, params, data)
  assert.throws(() => stream.write(0, layout, params, data), /Out-of-order/)
  assert.throws(() => stream.commit(2), /Incomplete/)
  stream.abort()
  f.player.update(0.2)
  assert.equal(f.draw().materialBindings.uploadedBytes, 120)
})

test('an inter-stage limit creates ordered runs without disabling a compatible vertex-only input', () => {
  const source = program(),
    run = particleRuns(7)
  const select = bindings => run(describe(source, { material: 'Probe', bindings }))
  const color = { color: [0.2, 0.3, 0.4], amount: 0.5 }
  assert.equal(select(color), 0)
  assert.equal(select({ height: 0.1 }), 0)
  assert.equal(select({ phase: { particle: 'phase' } }), 1)
  assert.equal(select(color), 2)
  assert.equal(select({}), 2)
})

test('independent play clocks and live parameters stay paired across reordered submissions', t => {
  const f = setup(t, dynamic(3))
  f.player.update(0.2)
  const second = f.player.play(f.compiled, { parameters: { level: 0.9, wash: [0.1, 0.2, 0.3] } })
  f.player.update(0.1)
  const b = { id: 'second', frame: second.frame, program: f.compiled }
  for (const order of [
    [f.first, b],
    [b, f.first],
  ]) {
    const s = f.draw(only('main'), order)
    assert.equal(s.calls, 1)
    const { sidecar, data } = f.batch()
    for (const [i, p] of order.entries()) {
      const values = p.id === 'first' ? [0.25, 0.3, 1, 0.8, 0.6] : [0.9, 0.1, 0.1, 0.2, 0.3]
      for (let j = i * 3; j < i * 3 + 3; j++) {
        near(sidecar.data.slice(j * 5, j * 5 + 5), values)
        near([data[j * 24 + 23]], [p.frame.time])
      }
    }
  }
})

test('malformed dynamic input cancels staged writes and retries at the same clock', t => {
  const f = setup(t, dynamic(3))
  f.player.update(0.2)
  f.draw()
  const { data } = f.play.frame
  const invalid = {
    ...f.play.frame,
    data: {
      ...data,
      particle(...args) {
        const v = data.particle(...args)
        if (args[1] !== 2) return v
        return { ...v, materials: { ...v.materials, twin: { ...v.materials.twin, color: [1, NaN, 0.4] } } }
      },
    },
  }
  for (let i = 0; i < 3; i++) {
    assert.throws(() => f.draw({}, [{ ...f.first, frame: invalid }]), /Non-finite material input color/)
    assert.equal(f.batch().mesh.visible, false)
    assert.equal(f.batch().sidecar.uploadedBytes, 0)
  }
  const retry = f.draw()
  assert.equal(retry.materialBindings.uploadedBytes, 120)
  assert.equal(retry.uploadedBytes, 6 * 96)
  assert.equal(f.draw().materialBindings.uploadedBytes, 0)
})

test('a failed material resize preserves the active mesh and can be retried without recreating every row', t => {
  const source = program(),
    create = source.create
  let made = 0,
    disposed = 0,
    fail = false
  source.create = ctx => {
    if (fail) throw Error('factory rejected')
    made++
    const m = create(ctx)
    m.addEventListener('dispose', () => disposed++)
    return m
  }
  const f = setup(t, definition(10000), { programs: [source], options: { maxParticles: 10000 } })
  f.player.update(0.1)
  f.draw({ budget: 1 })
  assert.equal(made, 1)
  const batch = f.batch(),
    mesh = batch.mesh,
    old = mesh.material
  fail = true
  assert.throws(() => f.draw(), /factory rejected/)
  assert.equal(mesh.material, old)
  assert.equal(disposed, 0)
  fail = false
  const full = f.draw()
  assert.equal(full.visible, 10000)
  assert.equal(made, 2)
  assert.equal(disposed, 1)
  assert.equal(f.batch().mesh, mesh)
  assert.notEqual(mesh.material, old)
  assert.equal(f.draw().uploadedBytes, 0)
  f.fx.dispose()
  f.fx.dispose()
  assert.equal(disposed, 2)
})

test('declared displacement contributes to bounds, and all renderer shapes preserve affine launch positions', t => {
  const a = probe()
  a.scale = 0.1
  const d = definition(1, a, {
    panel: { ...a, shape: { kind: 'mesh', mesh: 'Panel' } },
    stroke: { ...a, shape: { kind: 'stretched', length: 1, speed: 0.3 } },
  })
  d.bindings = { socket: { type: 'point3', space: 'world', missing: 'freeze' } }
  d.layers.unit.inputs = { position: { binding: 'socket' } }
  const socket = {
    position: [3.3, 0, -5],
    basis: [
      [2, 0.5, 0],
      [1, 1, 0],
      [0, 0.25, 1],
    ],
  }
  const f = setup(t, d, { input: { bindings: { socket } } })
  f.player.update(0.2)
  const view = new T.PerspectiveCamera(60, 1, 0.1, 100)
  const stats = f.draw({ views: [view], quality: 'adaptive' })
  assert.equal(stats.visible, 1)
  assert.equal(stats.materialBindings.groups, 3)
  for (const batch of f.batches()) near(batch.data.slice(0, 3), [3.34, 0.01, -5])
  assert.equal(f.batches().find(b => b.mesh.name.endsWith('mesh')).data[11], 2)
  const flat = program()
  flat.spec.render.displacement = 0
  const g = setup(t, d, { programs: [flat], input: { bindings: { socket } } })
  g.player.update(0.2)
  assert.equal(g.draw({ views: [view], quality: 'adaptive' }).visible, 0)
})

test('a program factory cannot share a mutable instance between incompatible binding layouts', t => {
  const spec = program()
  const reused = new T.MeshBasicNodeMaterial()
  let disposed = 0
  reused.addEventListener('dispose', () => disposed++)
  spec.create = () => reused
  const d = definition(1, probe(), { other: { material: 'Probe', shape: { kind: 'mesh', mesh: 'Panel' } } })
  assert.throws(() => setup(t, d, { programs: [spec] }), /reused an active instance/)
  assert.equal(disposed, 1)
})

test('a live play crossing two program variants uses exactly one packet per compatible layout', t => {
  const b = program('Other', 'normal')
  b.spec.render.queue = 3235
  const output = id => ({ ...probe(id), bindings: { height: 0.1 } })
  const d = definition(256, output(), { b: output('Other'), c: output(), d: output('Other') })
  const f = setup(t, d, { programs: [program(), b], options: { maxParticles: 256 } })
  f.player.update(0.1)
  const s = f.draw()
  assert.equal(s.calls, 2)
  assert.equal(s.materialBindings.instances, 1024)
  assert.deepEqual(
    f.batches().map(a => [a.mesh.renderOrder, a.program.spec.variant]),
    [
      [3230, 'color'],
      [3235, 'normal'],
    ],
  )
  assert.equal(
    f.batches().every(a => !a.sidecar),
    true,
  )
})
test('float32 boundaries agree for defaults, constants, curves and parameter ranges', t => {
  const max = 3.4028234663852886e38
  const source = program()
  const port = source.spec.parameters.amount
  delete port.min
  delete port.max
  const assets = createProgramResources([source])
  t.after(() => assets.dispose())
  function compile(value) {
    const doc = definition(1, {
      material: source.spec.id,
      shape: { kind: 'sprite' },
      bindings: { amount: value },
    })
    return compileEffect(doc, assets.resources)
  }
  for (const edge of [-max, max]) {
    compile(edge)
    compile({ curve: [[0, edge]] })
  }
  // Adjacent doubles which still round to finite float32s must be rejected too.
  for (const value of [-3.4028235e38, 3.4028235e38, 1e39]) {
    port.default = value
    assert.throws(() => createProgramResources([source]), {
      pointer: '/programs/0/spec/parameters/amount/default',
    })
    assert.throws(
      () => compile(value),
      e => e.pointer?.endsWith('/bindings/amount'),
    )
    assert.throws(
      () => compile({ curve: [[0, value]] }),
      e => e.pointer?.endsWith('/bindings/amount/curve/0/1'),
    )
    const doc = definition(1, {
      material: 'Probe',
      shape: { kind: 'sprite' },
      bindings: { amount: { param: 'level' } },
    })
    doc.params = {
      level: {
        read: 'live',
        type: 'float',
        unit: 'ratio',
        range: [-Math.abs(value), Math.abs(value)],
        default: 0,
      },
    }
    assert.throws(
      () => compileEffect(doc, assets.resources),
      e => e.pointer?.startsWith('/params/level/') || e.pointer?.endsWith('/amount/param'),
    )
  }
})
