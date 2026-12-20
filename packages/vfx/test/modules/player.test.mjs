import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, materialRenderState, VfxPlayer } from '../../src/index.ts'
import { definition, emit, resources } from '../simulation/fixture.mjs'

const fixture = () => {
  const last = { attribute: 'last' },
    frozen = { attribute: 'frozen' }
  const keep = { gt: [frozen, 0] }
  const hit = { gte: [{ param: 'heat' }, { param: 'threshold' }] }
  const memory = {
    parameters: { heat: 'float', threshold: { type: 'float', default: 0.5 } },
    attributes: {
      // Both updates read the previous row. The first hit records this point
      // before the latch switches on. A later zero field cannot undo the latch.
      last: {
        type: 'vec3',
        init: { particle: 'position' },
        update: { if: [keep, last, { particle: 'position' }] },
      },
      frozen: { type: 'uint', init: 0, update: { if: [{ or: [keep, hit] }, 1, 0] } },
    },
  }
  const spark = emit({ hz: 120 }, { speed: [1, 1] })
  return definition(spark, {
    data: {
      fields: { heat: 'float' },
      modules: { memory },
      emitters: {
        spark: {
          updateMode: 'fixed',
          use: [
            { module: 'memory', prefix: 'near_', args: { heat: { field: 'heat' } } },
            {
              module: 'memory',
              prefix: 'far_',
              args: { heat: { field: 'heat' }, threshold: 1.1 },
              map: { last: 'current' },
            },
          ],
          outputs: {
            offset: { sub: [{ attribute: 'near_last' }, { attribute: 'current' }] },
            tint: { mix: [[0, 0, 1], [1, 0, 0], { attribute: 'near_frozen' }] },
            gain: {
              smoothstep: [
                0,
                0.5,
                { length: { sub: [{ attribute: 'near_last' }, { attribute: 'current' }] } },
              ],
            },
          },
        },
      },
    },
  })
}

test('a reusable latch freezes a point at first field entry through skipped host frames and pause', () => {
  const doc = fixture(),
    program = compileEffect(doc, resources)
  let expected
  for (const hz of [1, 30, 60, 144]) {
    const player = new VfxPlayer()
    try {
      const h = player.play(program, {
        data: { fields: [{ id: 'hot', field: 'heat', position: [0, 0, -0.5], radius: 0.25, value: 1 }] },
      })
      player.update(0)
      const start = h.frame
      const sample = f => f.data.particle(f.bursts[0], 0)
      assert.equal(sample(start).attributes.near_frozen, 0)
      for (let i = 0; i < hz; i++) player.update(1 / hz)
      const current = h.frame,
        b = current.bursts[0],
        values = sample(current)
      assert.equal(values.attributes.near_frozen, 1)
      assert.equal(values.attributes.far_frozen, 0)
      assert.deepEqual(values.attributes.near_last, [0, 0, -0.375])
      assert.deepEqual(values.attributes.current, [0, 0, -1])
      assert.equal(values.gain, 1)
      assert.deepEqual(values.tint, [1, 0, 0])
      assert.deepEqual(values.offset, [0, 0, 0.625])
      assert.deepEqual(current.simulation.particle(b, 0).position, [0, 0, -1])
      expected ??= values
      assert.deepEqual(values, expected)
      player.update(0)
      assert.deepEqual(sample(h.frame), expected)
      h.data.setFields([])
      player.update(0.12345)
      assert.deepEqual(sample(h.frame).attributes.near_last, [0, 0, -0.375])
      assert.equal(sample(start).attributes.near_frozen, 0)
      assert.deepEqual(sample(current), expected)
      assert.equal(h.data.stats.attributes, 4)
    } finally {
      player.dispose()
    }
  }
})

test('the same definition survives JSON round-trip and failed updates report the operation that overflowed', () => {
  const doc = fixture()
  doc.data.emitters.spark.use[0].args.threshold = { mul: [2e38, { particle: 'time' }] }
  const program = compileEffect(JSON.stringify(doc), resources)
  const player = new VfxPlayer()
  try {
    const h = player.play(program)
    player.update(1)
    const old = h.frame
    assert.throws(
      () => player.update(0.9),
      e => e.pointer === '/data/emitters/spark/use/0/args/threshold/mul',
    )
    assert.equal(h.data.stats.disposed, true)
    assert.equal(player.activeCount, 0)
    assert.equal(old.data.particle(old.bursts[0], 0).attributes.near_frozen, 0)
  } finally {
    player.dispose()
  }
})

test('one material receives separate per-output values while phase, constants and play parameters stay native', () => {
  const p = (type, unit, value) => ({
    type,
    unit,
    default: value,
    mode: 'absolute',
    animatable: true,
    stage: 'fragment',
  })
  const spec = {
    id: 'Ink',
    family: 'Energy',
    variant: 'Core',
    render: materialRenderState({ queue: 3000 }),
    requirements: { outputs: ['sprite'], semantics: [], attributes: ['position'] },
    ports: ['edge', 'tone'],
    parameters: {
      edge: { ...p('float', 'ratio', 1), min: 0, max: 1 },
      tone: p('color', 'linear-srgb', [1, 1, 1]),
    },
  }
  const specs = { materials: new Map([['Ink', spec]]), meshes: new Set() }
  const layer = emit({}, { speed: [1, 1] })
  delete layer.simulation
  const output = layer.settings.output
  output.bindings = { edge: { particle: 'phase' }, tone: [0.5, 0.25, 0] }
  layer.settings.outputs = { shell: { ...output, bindings: { edge: { param: 'opacity' } } } }
  const d = definition(layer, {
    params: { opacity: { type: 'float', unit: 'ratio', default: 0.25, range: [0, 1], read: 'live' } },
  })
  const native = compileEffect(d, specs)
  assert.equal(native.data, undefined)
  assert.equal(native.simulation, undefined)
  output.bindings.edge = { length: { particle: 'position' } }
  layer.settings.outputs.shell.bindings.tone = { normalize: { mul: [{ particle: 'velocity' }, -1] } }
  const materialOnly = compileEffect(d, specs)
  assert.equal(materialOnly.data.emitters.spark.needsPose, true)
  assert(materialOnly.simulation.layers.spark)
  const player = new VfxPlayer()
  try {
    const h = player.play(materialOnly)
    player.update(0.25)
    const f = h.frame,
      b = f.bursts[0],
      m = f.data.particle(b, 0).materials
    assert.equal(m.main.edge, 0.25)
    assert.deepEqual(
      [...m.shell.tone].map(x => x + 0),
      [0, 0, 1],
    )
    assert.equal(m.main.tone, undefined)
    assert.equal(m.shell.edge, undefined)
    assert.equal(h.data.stats.attributes, 0)
    const def = fixture()
    def.layers.spark.settings.output.bindings = { edge: { attribute: 'near_frozen' } }
    const second = player.play(compileEffect(def, specs), {
      data: { fields: [{ field: 'heat', id: 'spark', position: [0, 0, -0.5], radius: 0.25, value: 1 }] },
    })
    player.update(0.5)
    const next = second.frame
    assert.equal(next.data.particle(next.bursts[0], 0).materials.main.edge, 1)
    assert.equal(f.data.particle(b, 0).materials.main.edge, 0.25)
    d.data = { fields: { heat: 'float', wind: 'vec3' } }
    output.bindings.edge = { field: 'heat', at: { add: [{ particle: 'position' }, { field: 'wind' }] } }
    const shifted = player.play(compileEffect(d, specs), {
      data: {
        fields: [
          { field: 'wind', id: 'guide', position: [0, 0, -0.25], radius: 0.25, value: [1, 0, 0] },
          { field: 'heat', id: 'lamp', position: [1, 0, -0.25], radius: 0.25, value: 0.75 },
        ],
      },
    })
    player.update(0.25)
    const old = shifted.frame
    const edge = frame => frame.data.particle(frame.bursts[0], 0).materials.main.edge
    assert.equal(edge(old), 0.75)
    assert.deepEqual(old.simulation.particle(old.bursts[0], 0).position, [0, 0, -0.25])
    shifted.data.setFields([])
    player.update(0)
    assert.equal(edge(shifted.frame), 0)
    assert.equal(edge(old), 0.75)
    output.bindings.edge.at = { particle: 'age' }
    assert.throws(
      () => compileEffect(d, specs),
      e => e.pointer === '/layers/spark/settings/output/bindings/edge/at',
    )
  } finally {
    player.dispose()
  }
})
