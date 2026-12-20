import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { assets, definition, straight, circle, arch } from './fixture.ts'
import { layout } from '../../src/webgpu/curves.ts'
import { band, programDefinition, trailDefinition } from './program.ts'

function setup(t, d = definition(), opts = {}, resources = assets(), render = {}) {
  t.after(() => resources.dispose())
  const program = compileEffect(d, resources.resources)
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const h = player.play(program, opts)
  const fx = createRenderer(resources, [program], render)
  t.after(() => fx.dispose())
  const first = Object.values(d.layers)[0].settings
  const mesh = first.output
    ? fx.trails.meshes.get(first.output.material)
    : fx.ribbons.meshes.get('beam:' + first.material)
  function draw(dt = 0, extra = {}, others = []) {
    player.update(dt)
    const plays = [h, ...others].map((handle, i) => ({ id: 'play' + i, frame: handle.frame, program }))
    return fx.draw(plays, { clock: h.time, step: dt, ...extra })
  }
  return { draw, player, h, fx, mesh, program }
}
const near = (a, b, eps = 1e-6) => assert(Math.abs(a - b) < eps, a + ' != ' + b)
function vector(attr, i, v) {
  v.forEach((x, k) => near(attr.getComponent(i, k), x))
}
function checkIndices(g, counts) {
  let offset = 0,
    pair = 0
  for (const n of counts) {
    for (let i = 1; i < n; i++) {
      const j = (pair + i) * 2
      assert.deepEqual(Array.from(g.index.array.slice(offset, offset + 6)), [
        j - 2,
        j - 1,
        j + 1,
        j - 2,
        j + 1,
        j,
      ])
      offset += 6
    }
    pair += n
  }
  assert.equal(g.drawRange.count, offset)
  assert.deepEqual(g.index.updateRanges, [{ start: 0, count: offset }])
  const { data } = g.getAttribute('position')
  assert.deepEqual(data.updateRanges, [{ start: 0, count: 2 * pair * data.stride }])
  return data
}
test('continuous two-edge geometry preserves joints and world UVs on the opening frame', t => {
  const d = definition(straight, { uv: { tileLength: 0.7, scroll: 2, offset: -0.3 } })
  Object.assign(d.layers.beam.inputs, { gain: 1.5, tint: [1, 0.5, 0.25] })
  const { draw, h, mesh, fx } = setup(t, d)
  const s = draw().ribbons,
    g = mesh.geometry
  const buffer = checkIndices(g, [49])
  assert.equal(s.uploadedBytes, (49 * 2 * 16 + 48 * 6) * 4)
  assert.equal(s.beams, 1)
  assert.equal(s.histories, 0)
  assert.equal(s.points, 0)
  assert.equal(s.triangles, 96)
  assert.equal(s.beamPairs, 49)
  assert.equal(s.calls, 1)
  assert.equal(mesh.visible, true)
  assert.equal(h.frame.ribbons[0].path, h.frame.paths.route)
  const { position, uv, span, stripTint } = g.attributes
  let last = -Infinity
  const positions = []
  for (let i = 0; i < 49; i++) {
    const x = position.getX(2 * i)
    assert(x > last)
    last = x
    positions.push(x)
    for (const side of [0, 1]) {
      const k = 2 * i + side
      vector(position, k, [x, 0, 0])
      vector(uv, k, [(x + 2) / 0.7 - 0.3, side])
      vector(span, k, [1, 0, 0, side ? 0.08 : -0.08])
      vector(stripTint, k, [1.5, 0.75, 0.375, 1])
    }
  }
  for (const x of [-2, -0.77, 1, 2]) assert(positions.some(v => Math.abs(v - x) < 1e-6))
  draw(0.25)
  assert.equal(mesh.geometry, g)
  assert.equal(g.attributes.position.data, buffer)
  for (const [i, x] of positions.entries()) near(uv.getX(i * 2), (x + 2) / 0.7 + 0.2)
  fx.dispose()
  fx.dispose()
  assert.equal(mesh.parent, null)
  assert.equal(g.index, null)
  assert.equal(g.getAttribute('position'), undefined)
})

test('progress clips only the final triangle pair and never stretches the revealed UV prefix', t => {
  const d = definition()
  d.params = { amount: { type: 'float', unit: 'ratio', range: [-1, 2], default: -0.5, read: 'live' } }
  d.layers.beam.inputs.progress = { param: 'amount' }
  const { h, mesh, draw } = setup(t, d)
  assert.equal(draw().quality.byKind.ribbons.requested, 0)
  assert.equal(h.frame.ribbons[0].progress, 0)
  assert(!mesh.visible)
  let prefix = []
  for (const fraction of [0.002, 0.25, 0.31, 0.75, 0.952, 1.2]) {
    h.setParameter('amount', fraction)
    const { beamPairs } = draw(0.05).ribbons,
      n = beamPairs - 1
    const { progress, to } = h.frame.ribbons[0]
    near(progress, Math.min(1, fraction))
    near(to[0], -2 + 4 * progress)
    checkIndices(mesh.geometry, [beamPairs])
    const { position, uv } = mesh.geometry.attributes
    near(uv.getX(2 * n), progress)
    vector(position, 2 * n, to)
    const values = Array.from({ length: n }, (_, i) => [position.getX(2 * i), uv.getX(2 * i)])
    assert.deepEqual(values.slice(0, prefix.length), prefix)
    prefix = values
  }
})
test('path-facing loop transports both strip edges and winding to the exact seam', t => {
  const { h, draw, mesh } = setup(t, definition(circle, { facing: 'path' }))
  const { beamPairs } = draw().ribbons
  const { position, span, uv } = mesh.geometry.attributes
  assert.equal(beamPairs, 49)
  const { path } = h.frame.ribbons[0]
  for (let i = 0; i < beamPairs; i++) {
    const d = i / 48
    const f = path.sampleDistance(d * path.length)
    for (const side of [0, 1]) {
      const j = 2 * i + side
      vector(
        position,
        j,
        f.position.map((x, k) => x + f.normal[k] * (side ? -0.08 : 0.08)),
      )
      vector(span, j, [...f.binormal, 0])
      vector(uv, j, [d, side])
    }
  }
  for (const side of [0, 1])
    for (let k = 0; k < 3; k++)
      assert.equal(position.getComponent(side, k), position.getComponent(96 + side, k))
  const point = i => new T.Vector3().fromBufferAttribute(position, i)
  for (let j = 0; j < 96; j += 2) {
    const u = point(j + 1).sub(point(j)),
      v = point(j + 3).sub(point(j))
    assert(u.cross(v).z > 0)
  }
})
test('live bindings transport offsets and tail freezes the last visible snapshot', t => {
  const d = definition({
    kind: 'spline',
    from: [0, 0, 0],
    segments: [
      { kind: 'line', to: [1, 0, 0] },
      { kind: 'line', to: { binding: 'blade', offset: [0.5, 0, 0] } },
    ],
  })
  d.bindings = { blade: { type: 'point3', space: 'world', missing: 'freeze' } }
  let pose = { position: [2, 0, 0], scale: [2, 1, 1] }
  const { h, draw, mesh } = setup(t, d, { bindings: { blade: () => pose } })
  draw()
  const first = h.frame.paths.route
  assert.deepEqual(first.to, [3, 0, 0])
  draw(0.25)
  assert.equal(first, h.frame.paths.route)
  pose.position[0] = 4
  const s = draw(0.5).ribbons
  const held = h.frame.paths.route
  assert.deepEqual(first.to, [3, 0, 0])
  assert.deepEqual(held.to, [5, 0, 0])
  assert.notEqual(first, held)
  pose = { position: [9, 0, 0] }
  for (const dt of [0.25, 0.125, 0.125]) {
    const stats = draw(dt).ribbons
    const row = h.frame.ribbons[0]
    assert.equal(row.phase, 'tail')
    assert.equal(row.path, held)
    near(row.gain, (1.5 - h.time) * 2)
    assert.equal(stats.retained, 1)
    assert.equal(stats.beamPairs, s.beamPairs)
    vector(mesh.geometry.attributes.position, 2 * stats.beamPairs - 1, [5, 0, 0])
    near(mesh.geometry.attributes.stripTint.getW(0), row.gain)
  }
  assert.equal(draw(0.25).ribbons.uploadedBytes, 0)
  assert(!mesh.visible)
  assert.equal(mesh.geometry.drawRange.count, 0)
})
test('swept ribbons, beams and independent material batches share visibility and quality limits', t => {
  const d = definition(arch)
  d.layers.sweep = { type: 'ribbon', inputs: { from: [0, 0, 0], to: [1, 0, 0], width: 0.07 } }
  d.layers.second = structuredClone(d.layers.beam)
  d.layers.third = structuredClone(d.layers.beam)
  d.layers.third.settings.material = 'Silk'
  for (const key of ['sweep', 'second', 'third'])
    d.timeline[key] = { kind: 'window', layer: key, duration: 1 }
  const { draw, fx, mesh } = setup(t, d)
  const { ribbons, quality } = draw()
  assert.equal(ribbons.calls, 3)
  assert.equal(ribbons.beams, 3)
  assert.equal(ribbons.histories, 1)
  assert.equal(ribbons.points, 1)
  assert.equal(quality.byKind.ribbons.drawn, 4)
  checkIndices(mesh.geometry, [49, 49])
  const hide = draw(0.1, { visible: (_, layer) => layer === 'third' })
  assert.equal(hide.ribbons.calls, 1)
  assert.equal(hide.ribbons.beams, 1)
  assert.equal(hide.ribbons.histories, 1)
  assert.equal(hide.quality.byKind.ribbons.requested, 1)
  assert(!mesh.visible)
  assert(fx.ribbons.meshes.get('beam:Silk').visible)
  const reduced = draw(0.01, { budget: 0, budgets: { ribbons: 2 } })
  assert.equal(reduced.ribbons.submitted, 2)
  assert.equal(reduced.quality.byKind.ribbons.budgeted, 2)
  const hidden = draw(0.01, { budgets: { ribbons: 0 } })
  assert.equal(hidden.ribbons.uploadedBytes, 0)
  assert.equal(hidden.ribbons.calls, 0)
  assert.equal(hidden.ribbons.clipped, 4)
  assert.equal(draw(0.01).ribbons.beams, 3)
})
test('zero-length runs are free and a short full loop is never a single collapsed quad', t => {
  const zero = definition({ kind: 'line', from: [2, 0, 0], to: [2, 0, 0] })
  const a = setup(t, zero)
  assert.equal(a.draw().quality.byKind.ribbons.requested, 0)
  assert.equal(a.draw(0.1).ribbons.beamPairs, 0)
  assert(!a.mesh.visible)
  const loop = definition(
    {
      kind: 'bezier',
      from: [0, 0, 0],
      to: [0, 0, 0],
      controls: [
        [2, 1, 0],
        [-2, 1, 0],
      ],
    },
    { segments: 1 },
  )
  const b = setup(t, loop)
  assert.equal(b.draw().ribbons.beamPairs, 4)
  checkIndices(b.mesh.geometry, [4])
})
test('conservative bounds retain a bent beam whose endpoints lie outside the view', t => {
  const d = definition({
    kind: 'spline',
    from: [9, 0, 0],
    segments: [
      {
        kind: 'bezier',
        controls: [
          [-3, 1, 0],
          [-3, 1, 0],
        ],
        to: [9, 0, 0],
      },
    ],
  })
  const { draw, mesh } = setup(t, d)
  function camera(x) {
    const view = new T.PerspectiveCamera(45, 1, 0.1, 30)
    view.position.set(x, 0, 5)
    view.updateMatrixWorld()
    return view
  }
  const nearView = camera(0),
    far = camera(-30)
  const hidden = draw(0, { views: [far], quality: 'adaptive' })
  assert.equal(hidden.quality.byKind.ribbons.culled, 1)
  assert.equal(hidden.ribbons.beams, 0)
  assert(!mesh.visible)
  assert.equal(draw(0, { views: [nearView], quality: 'adaptive' }).ribbons.beams, 1)
  assert.equal(draw(0, { views: [far, nearView], quality: 'adaptive' }).ribbons.beams, 1)
  assert(mesh.visible)
})
test('program rows share one strip without connecting windows, clocks or live parameters', t => {
  const { draw, h, player, mesh, fx, program } = setup(
    t,
    programDefinition(),
    {},
    createProgramResources([band]),
  )
  const s = draw(0.125).ribbons
  assert.equal(s.beams, 3)
  assert.equal(s.calls, 2)
  assert.equal(s.triangles, 384)
  assert.equal(s.uploadedBytes, (65 * 2 * (20 * 2 + 16) + 64 * 6 * 3) * 4)
  const defaults = fx.ribbons.meshes.get('beam:Band#1')
  assert.equal(defaults.geometry.getAttribute('stripInput0'), undefined)
  const fallback = defaults.geometry.attributes.stripInfo
  vector(fallback, 129, [1, 0, 0.125])
  const h2 = player.play(program, { parameters: { brightness: 0.75, dye: [1, 0.8, 0.6] } })
  h.setParameter('brightness', 0.25)
  h.setParameter('dye', [0.2, 0.4, 0.6])
  const b = draw(0.125, {}, [h2]).ribbons
  assert.equal(b.calls, 2)
  assert.equal(b.beams, 6)
  checkIndices(mesh.geometry, [65, 65, 65, 65])
  const { position, uv, stripInfo, stripInput0 } = mesh.geometry.attributes
  for (let i = 0; i < 520; i++) {
    const first = i < 260,
      age = first ? 0.25 : 0.125
    const distance = position.getX(i) + 2
    vector(stripInfo, i, [distance / 4, i % 260 < 130 ? 0 : layout.length, age])
    vector(stripInput0, i, first ? [0.2, 0.4, 0.6, 0.25] : [1, 0.8, 0.6, 0.75])
    near(uv.getX(i), distance / 0.7 - 0.2 + 1.5 * age)
  }
  h.stop('kill')
  assert.equal(draw(0, {}, [h2]).ribbons.beams, 3)
  checkIndices(mesh.geometry, [65, 65])
  vector(stripInput0, 0, [1, 0.8, 0.6, 0.75])
})
test('shared mutable materials are rejected before changing or disposing their first owner', t => {
  const instance = new T.MeshBasicNodeMaterial()
  const a = createProgramResources([{ ...band, create: () => instance }])
  t.after(() => a.dispose())
  const p = compileEffect(definition(straight, { material: 'Band' }), a.resources)
  let disposed = 0
  instance.addEventListener('dispose', () => disposed++)
  const first = createRenderer(a, [p], {})
  t.after(() => first.dispose())
  const node = instance.positionNode
  assert.throws(() => createRenderer(a, [p], {}), /reused an active instance/)
  assert.equal(instance.positionNode, node)
  assert.equal(disposed, 0)
  first.dispose()
  assert.equal(disposed, 1)
  const again = createRenderer(a, [p], {})
  again.dispose()
  assert.equal(disposed, 2)
})

test('timed reveal samples the exact release key on regular and irregular frame intervals', t => {
  const rows = []
  for (const steps of [Array(75).fill(1 / 60), [0.041, 0.176, 0.428, 0.605], [1.25]]) {
    const d = definition(arch)
    d.layers.beam.inputs.progress = {
      linear: [
        [0, 0],
        [0.25, 0.35],
        [1, 1],
      ],
    }
    const { draw, h } = setup(t, d)
    let result
    for (const dt of steps) result = draw(dt)
    const { path, progress, gain, to, phase } = h.frame.ribbons[0]
    assert.equal(phase, 'tail')
    assert.equal(progress, 1)
    assert.deepEqual(to, path.to)
    assert.equal(gain, 0.5)
    rows.push(result.ribbons.beamPairs)
  }
  assert.deepEqual(rows, [49, 49, 49])
})

test('trail points retain particle phase while live parameters, clock and death fade continue', t => {
  const { draw, h, mesh } = setup(t, trailDefinition(), {}, createProgramResources([band]))
  assert.equal(draw().trails.pairs, 0)
  for (const dt of [0.25, 0.25, 0.25]) draw(dt)
  h.setParameter('brightness', 0.3)
  h.setParameter('dye', [0.7, 0.6, 0.5])
  const s = draw().trails
  assert.equal(s.calls, 1)
  assert.equal(s.submitted, 2)
  assert.equal(s.histories, 2)
  assert.equal(s.pairs, 8)
  assert.equal(s.triangles, 12)
  checkIndices(mesh.geometry, [4, 4])
  const { stripInfo, stripInput0, uv, position, stripTint } = mesh.geometry.attributes
  for (let i = 0; i < 16; i++) {
    const ordinal = Math.floor(i / 2) % 4,
      phase = ordinal / 4
    vector(stripInfo, i, [phase, i < 8 ? 0 : layout.length, 0.75])
    vector(stripInput0, i, [0.7, 0.6, 0.5, 0.3])
    vector(position, i, [-2 + 4 * phase, 0, 0])
    vector(uv, i, [1 - ordinal / 3, i % 2])
  }
  h.setParameter('brightness', 0.6)
  const end = draw(0.375).trails
  assert.equal(end.retained, 2)
  assert.equal(end.submitted, 2)
  checkIndices(mesh.geometry, [3, 3])
  vector(stripInfo, 0, [0.25, 0, 1.125])
  vector(stripInfo, 10, [0.75, layout.length, 1.125])
  near(stripInput0.getW(0), 0.6)
  near(stripTint.getW(0), 0.875)
  const gone = draw(1).trails
  assert.equal(gone.points, 0)
  assert.equal(gone.uploadedBytes, 0)
  assert.equal(mesh.visible, false)
})

test('an intervening transparent layout preserves A/B/A strip order', t => {
  const d = programDefinition(),
    { upper, defaults, lower } = d.layers
  d.layers = { upper, defaults, lower }
  const { draw, fx } = setup(t, d, {}, createProgramResources([band]))
  assert.equal(draw(0.3).ribbons.calls, 3)
  const order = [...fx.ribbons.meshes.values()].map(m => !!m.geometry.attributes.stripInput0)
  assert.deepEqual(order, [true, false, true])
})

test('device limits apply before allocating a strip and a smaller retry can draw', t => {
  const maxBufferSize = 49 * 2 * 16 * 4
  const renderer = {
    initialized: true,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize } } },
  }
  const d = definition(straight, { segments: 64 })
  d.params = { reach: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.75, read: 'live' } }
  d.layers.beam.inputs.progress = { param: 'reach' }
  const { h, draw, mesh } = setup(t, d, {}, assets(), { renderer })
  assert.equal(draw().ribbons.beamPairs, 49)
  assert.equal(mesh.geometry.attributes.position.data.array.byteLength, maxBufferSize)
  h.setParameter('reach', 1)
  assert.throws(() => draw(), /Strip vertex buffer exceeds device limits/)
  assert(!mesh.visible)
  assert.equal(mesh.geometry.drawRange.count, 0)
  h.setParameter('reach', 0.125)
  assert.equal(draw().ribbons.beams, 1)
  assert(mesh.visible)
})
test('a program requiring a host scene sampler fails at the consuming material path', t => {
  const program = {
    ...band,
    spec: { ...band.spec, requirements: { ...band.spec.requirements, sceneColor: true } },
  }
  const a = createProgramResources([program])
  t.after(() => a.dispose())
  for (const [d, pointer] of [
    [programDefinition(), '/layers/upper/settings/material'],
    [trailDefinition(), '/layers/unit/settings/output/material'],
  ]) {
    const p = compileEffect(d, a.resources)
    assert.throws(() => createRenderer(a, [p], {}), { pointer })
  }
})

test('a black program tint still submits opaque coverage', t => {
  const d = definition()
  d.layers.beam.inputs.tint = [0, 0, 0]
  const { draw, mesh } = setup(t, d)
  const result = draw()
  assert.equal(result.ribbons.beams, 1)
  vector(mesh.geometry.attributes.stripTint, 0, [0, 0, 0, 1])
})

test('trail points retain the wrapped rendering phase from analytic and simulated particles', t => {
  const d = trailDefinition(),
    motion = d.layers.unit.settings.motion
  delete motion.velocity
  motion.sweep = {
    kind: 'stream',
    length: 3,
    turns: 0.7,
    expand: 0.2,
    wobble: 0.03,
    cycle: { period: [0.2, 0.2], repeat: true },
  }
  const analytic = setup(t, d, {}, createProgramResources([band]))
  d.layers.unit.simulation = {}
  const simulated = setup(t, d, {}, createProgramResources([band]))
  for (let i = 0; i < 17; i++) {
    const histories = [analytic, simulated].map(({ draw, mesh }) => {
      const { trails } = draw(i ? 0.05 : 0)
      if (!i) return []
      assert.equal(trails.pairs, 2 * (i + 1))
      const { stripInfo } = mesh.geometry.attributes
      return Array.from({ length: i + 1 }, (_, j) => stripInfo.getX(2 * j))
    })
    assert.deepEqual(...histories)
    const phases = histories[0]
    for (let j = 1; j < phases.length; j++) {
      const delta = phases[j] - phases[j - 1]
      near(delta < 0 ? delta + 1 : delta, 0.25)
    }
  }
})
