import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { prepare } from './cases.mjs'
import {
  impactProfile,
  impactMargins,
  visibleImpacts,
  emitImpact,
} from '../fixtures/samples/impact-field/profile.ts'

const pack = prepare()

test('the authored library links four masks and four bounded resident emitters', () => {
  const { service, document, textures } = pack
  assert.deepEqual(textures, ['T_FX_Flare', 'T_FX_Glow', 'T_FX_Smoke', 'T_FX_Spark'])
  assert.deepEqual(Object.keys(service.effects), ['ImpactSteel', 'ImpactStep'])
  for (const { id, layers } of document.effects) {
    const spec = service.effects[id]
    assert.equal(spec.signal, 'hit')
    assert.equal(spec.particles, 16)
    assert.equal(spec.maxActivations, 8)
    assert.equal(spec.tailUs, id === 'ImpactStep' ? 480_000 : 320_000)
    assert.equal(spec.layers.length, 2)
    for (const { settings, inputs } of Object.values(layers)) {
      assert.equal(settings.space, 'world')
      assert.deepEqual(inputs, { position: { event: 'point' }, direction: { event: 'normal' } })
    }
  }
})

test('cell margins cover travel plus sprite or stretched geometry over the authored lifetime', () => {
  const upper = x => (Array.isArray(x) ? Math.max(...x) : x)
  for (const { id, layers } of pack.document.effects)
    for (const { settings: s } of Object.values(layers)) {
      const { speed, gravity, shape } = s.motion,
        g = Math.hypot(...gravity),
        life = upper(s.lifetime)
      const travel = shape.radius + upper(speed) * life + 0.5 * g * life ** 2
      const width = upper(s.startSize) * Math.max(...s.output.size.map(k => k[1]))
      const out = s.output.shape
      const extent =
        out.kind === 'stretched' ? width * (out.length + 1) + (upper(speed) + g * life) * out.speed : width
      assert(travel + extent <= impactMargins[id], id + ' visibility margin too small')
    }
})

test('sample contact trace includes swept mesh hits, airborne landings and repeat hits across cells', () => {
  const { targets, contacts } = pack
  assert.equal(targets.length, 7)
  const cut = contacts.filter(c => c.effect === 'ImpactSteel'),
    step = contacts.filter(c => c.effect === 'ImpactStep')
  assert.equal(cut.length, 19)
  assert.equal(step.length, 7)
  assert.equal(new Set(contacts.map(c => c.id)).size, 26)
  assert.deepEqual(
    step.map(s => s.frame),
    [29, 29, 106, 108, 132, 132, 175],
  )
  const cells = new Map()
  for (const { point, normal, fraction, target } of contacts) {
    assert(point.every(Number.isFinite))
    assert(Math.abs(Math.hypot(...normal) - 1) < 1e-6)
    assert(fraction >= 0 && fraction <= 1)
    const cell = point.map(v => Math.floor(v / impactProfile.cellSize)).join(',')
    if (!cells.has(target)) cells.set(target, new Set())
    cells.get(target).add(cell)
  }
  assert.equal(cells.size, 9)
  assert.equal([...cells].filter(([key, set]) => key.startsWith('Drone') && set.size > 1).length, 2)
})

test('world contact adapter copies mutable vectors, normalizes normals and preserves priorities', () => {
  const accepted = []
  const fake = {
    emit(effect, command) {
      accepted.push({ effect, command })
      return true
    },
  }
  const hit = { id: 's0', point: new T.Vector3(-1, 2, 3), normal: new T.Vector3(0, 0, -4), time: 0.21 }
  assert(emitImpact(fake, 'ImpactSteel', hit))
  emitImpact(fake, 'ImpactStep', { ...hit, id: 's1' })
  emitImpact(fake, 'ImpactStep', { ...hit, id: 's2', importance: 0 })
  hit.normal.setScalar(0)
  hit.point.setScalar(0)
  assert.deepEqual(accepted[0], {
    effect: 'ImpactSteel',
    command: { id: 's0', time: 0.21, importance: 2, data: { point: [-1, 2, 3], normal: [0, 0, -1] } },
  })
  assert.deepEqual(
    accepted.map(a => a.command.importance),
    [2, 1, 0],
  )
  assert.throws(() => emitImpact(fake, 'ImpactStep', hit), RangeError)
})

test('camera culling covers overhanging tails, signed cells and camera movement', () => {
  const camera = new T.PerspectiveCamera(60, 1, 0.01, 50)
  camera.coordinateSystem = T.WebGPUCoordinateSystem
  camera.position.set(0, 0, 5)
  camera.updateProjectionMatrix()
  const visible = visibleImpacts(camera)
  assert(visible({ effect: 'ImpactSteel', cell: [-1, -1, -1] }))
  assert(visible({ effect: 'ImpactStep', cell: [4, 0, 0] }))
  assert(!visible({ effect: 'ImpactSteel', cell: [19, 0, 0] }))
  assert(visible({ effect: 'Other', cell: [19, 0, 0] }))
  camera.position.x = 20
  assert(visibleImpacts(camera)({ effect: 'ImpactSteel', cell: [19, 0, 0] }))
  assert.throws(() => visibleImpacts(camera, 0), RangeError)
})
