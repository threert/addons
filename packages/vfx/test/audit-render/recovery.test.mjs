import { test } from 'node:test'
import assert from 'node:assert/strict'
import { basic, measure, mock, compute, persistent, ground } from './probe.mjs'

const hide = { outputVisible: (_id, _layer, key) => key !== 'bright' }
// The source is finite. Only evaluating the bright sibling overflows float32.
const hot = {
  material: 'Shell',
  shape: { kind: 'sprite' },
  gain: { attribute: 'value', base: 0, scale: 1000 },
}
const value = { attributes: { value: { type: 'float', init: 1e38 } } }
function faultySibling() {
  const d = basic(1),
    e = d.layers.unit.settings
  e.output.opacity = [
    [0, 0],
    [1, 1],
  ]
  e.outputs = { bright: structuredClone(hot) }
  d.data = { emitters: { unit: structuredClone(value) } }
  return d
}

test('a failed sibling cannot suppress the next upload at the same timestamp', () => {
  measure(faultySibling(), {}, {}, ({ player, draw, batches }) => {
    player.update(0.1)
    draw(hide)
    player.update(0.4)
    assert.throws(() => draw(), /gain exceeds the float range/)
    draw(hide)
    const b = batches()[0]
    assert.equal(b.data[3], 0.5)
    assert.equal(b.mesh.geometry.attributes.fxScale.getX(0), 0.5)
    assert.equal(b.uploadedBytes, 96)
    draw(hide)
    assert.equal(b.uploadedBytes, 0)
  })
})

test('prior failed field snapshots leave no stale material binding rows', () => {
  const d = faultySibling()
  d.layers.unit.settings.output.bindings = { gain: { field: 'temp' } }
  d.data.fields = { temp: 'float' }
  const data = { fields: [{ field: 'temp', id: 'lamp', position: [0, 0, 0], radius: 4, value: 2 }] }
  measure(d, { mode: 'vertex' }, { data }, ({ player, draw, batches, h }) => {
    for (let i = 0; i < 20; i++) {
      player.update(0.01)
      assert.throws(() => draw(), /gain exceeds the float range/)
    }
    player.update(0.01)
    const stats = draw(hide)
    const b = batches()[0]
    assert.equal(stats.materialBindings.hostInstances, 1)
    assert.equal(stats.materialBindings.uploadedBytes, 4)
    assert.equal(b.sidecar.components, 1)
    const expected = h.frame.data.sample('temp', [0.21, 0, 0])
    assert.ok(expected > 1)
    assert.equal(b.sidecar.data[0], Math.fround(expected))
    assert.equal(b.data[23], Math.fround(0.21))
    assert.equal(draw(hide).materialBindings.uploadedBytes, 0)
  })
})

test('failure after a resident submission does not accumulate live allocations', () => {
  const d = basic(),
    layer = (d.layers.hot = structuredClone(d.layers.unit))
  layer.settings.output = structuredClone(hot)
  d.timeline.explode = { kind: 'burst', layer: 'hot', count: 1 }
  d.data = { emitters: { hot: structuredClone(value) } }
  measure(d, { ...compute, maxPlays: 1, maxParticles: 257 }, {}, ({ player, draw, input }) => {
    player.update(0.1)
    mock.jobs.length = 0
    for (let i = 0; i < 10; i++) {
      assert.throws(() => draw({}, [{ ...input, id: 'live' + i }]), /gain exceeds the float range/)
    }
    assert.equal(mock.jobs.filter(name => name.includes('analytic particle motion')).length, 10)
    const { gpu } = draw({ visible: (_, layer) => layer !== 'hot' })
    assert.equal(gpu.retired, 0)
    assert.equal(gpu.bursts, 1)
  })
})

test('a rejected compute dispatch does not advance the persistent checkpoint', () => {
  let reject = true
  const renderer = {
    ...mock,
    compute(node) {
      if (reject && node.name.includes('persistent')) {
        reject = false
        throw Error('dispatch rejected')
      }
    },
  }
  measure(persistent(), { renderer, mode: 'compute' }, {}, ({ player, draw }) => {
    player.update(0.1)
    assert.throws(() => draw(), /dispatch rejected/)
    const { gpu } = draw()
    assert.equal(gpu.persistent, 256)
    assert.equal(gpu.stateSteps, 10)
    assert.equal(gpu.stateResets, 1)
    assert.equal(draw().gpu.stateSteps, 0)
  })
})

test('a throwing terrain query cannot poison a single-slot projected mesh pool', () => {
  const d = ground()
  d.layers.lost.inputs.position = [0, 0, -5]
  measure(d, { maxMeshes: 1 }, {}, ({ player, draw, input }) => {
    player.update(0.1)
    const frame = input.frame,
      surfaces = {
        ...frame.surfaces,
        height() {
          throw Error('transient CPU surface failure')
        },
      }
    assert.throws(
      () => draw({}, [{ ...input, frame: { ...frame, surfaces } }]),
      /transient CPU surface failure/,
    )
    const first = draw().windows
    assert.equal(first.calls, 1)
    assert.ok(first.triangles > 0)
    assert.equal(draw({}, []).windows.calls, 0)
    assert.equal(draw().windows.triangles, first.triangles)
  })
})
