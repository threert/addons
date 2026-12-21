import assert from 'node:assert/strict'
import test from 'node:test'
import { PerspectiveCamera, RenderTarget, Scene, Vector3 } from 'three/webgpu'
import { prepareSimulation } from '../../src/webgpu/composite/simulation.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { mock } from '../audit-render/probe.mjs'
import { definition, program } from '../bindings/fixture.ts'

function host(compileAsync = mock.compileAsync) {
  return {
    renderer: { ...mock, compileAsync },
    camera: new PerspectiveCamera(),
    scene: new Scene(),
    maxPlays: 2,
  }
}

function particles(root) {
  let attributes
  root.traverse(node => {
    if (node.geometry?.instanceCount && node.geometry.attributes.fxCenter) {
      assert.equal(attributes, undefined, 'the emitter should use one shared batch')
      attributes = node.geometry.attributes
    }
  })
  assert.ok(attributes)
  return attributes
}

test('plays share one warmup and batch, with independent events, live controls and anchors', async t => {
  const effect = definition(2)
  effect.finish = 'manual'
  effect.signals = { hit: { at: 'point3' } }
  effect.bindings = { tip: { type: 'point3', space: 'world', missing: 'freeze' } }
  effect.params = { power: { type: 'float', unit: 'ratio', read: 'live', default: 0.5, range: [0, 1] } }
  effect.layers.unit.inputs = { position: { binding: 'tip' }, gain: { param: 'power' } }
  effect.timeline.shot.on = 'hit'
  let compiles = 0
  const setup = host(async (_, camera, scene) => {
    assert.equal(camera, setup.camera)
    assert.equal(scene, setup.scene)
    compiles++
  })
  const simulation = await prepareSimulation({ definition: effect, programs: [program()] }, setup)
  t.after(() => simulation.dispose())
  assert.equal(simulation.warmup.copies, 2)
  assert.equal(simulation.root.parent, null)
  setup.scene.add(simulation.root)

  const tip = new Vector3(1, 2, 3)
  const first = simulation.play({
    origin: [0, 100, 0],
    seed: 7,
    bindings: { tip: () => tip },
    parameters: { power: 0.75 },
  })
  const second = simulation.play({ bindings: { tip: () => [5, 6, 7] } })
  assert.throws(() => simulation.play({ bindings: { tip } }), { pointer: '/plays' })
  const info = { id: 'one', data: { at: [2, 3, 4] } }
  assert.throws(() => first.sendEvent('hit', { id: 'bad', data: { at: 9 } }), {
    pointer: '/events/hit/data/at',
  })
  assert.equal(first.sendEvent('hit', info), true)
  assert.equal(first.sendEvent('hit', info), false)
  assert.equal(second.sendEvent('hit', info), true)
  const stats = simulation.update(0.25)
  assert.equal(stats.plays, 2)
  assert.equal(stats.particles.submitted, 4)
  assert.equal(stats.particles.calls, 1)
  assert.deepEqual([first.time, second.time], [0.25, 0.25])
  const { fxCenter, fxTint } = particles(simulation.root)
  assert.deepEqual([fxCenter.getY(0), fxCenter.getY(2)], [2, 6])
  assert.deepEqual([fxTint.getX(0), fxTint.getX(2)], [0.75, 0.5])

  tip.y = 9
  first.setParameter('power', 0.25)
  simulation.update(0)
  assert.deepEqual([fxCenter.getY(0), fxCenter.getY(2)], [9, 6])
  assert.deepEqual([fxTint.getX(0), fxTint.getX(2)], [0.25, 0.5])
  first.resetParameter('power')
  simulation.update(0)
  assert.equal(fxTint.getX(0), 0.5)
  first.dispose()
  const next = simulation.play({ bindings: { tip } })
  assert.equal(compiles, 1)
  await simulation.dispose()
  assert.deepEqual([second.state, next.state], ['disposed', 'disposed'])
  assert.equal(setup.scene.children.length, 0)
  assert.equal(simulation.root.children.length, 0)
  assert.throws(() => simulation.update(0), { pointer: '/runtime' })
})

test('child emitters inherit origin and seed from each play and borrow the host library', async t => {
  const child = definition()
  child.layers.unit.settings.motion.shape = {
    kind: 'box',
    scale: [1, 2, 3],
    offset: [0, 0, 0],
    angles: [0, 0, 0],
  }
  const parent = { id: 'Shell', parts: { sparks: { effect: child.id } } }
  const assets = createProgramResources([program()])
  const pending = prepareSimulation({ definition: parent, parts: [child], assets }, host())
  parent.id = 'Changed'
  child.timeline.shot.count = 10
  const simulation = await pending
  t.after(async () => {
    await simulation.dispose()
    assets.dispose()
  })
  function sample(seed, y = 0) {
    const play = simulation.play({ origin: [0, y, 0], seed })
    assert.equal(simulation.update(0.25).submitted, 1)
    const center = particles(simulation.root).fxCenter.getY(0)
    play.stop('kill')
    return center
  }
  const first = sample(7)
  assert.equal(sample(7), first)
  assert.notEqual(sample(8), first)
  assert.ok(Math.abs(sample(7, 4) - first - 4) < 1e-6)
  await simulation.dispose()
  assert.equal(assets.disposed, false)
})

test('failed or cancelled preparation releases the staged group and preserves borrowed assets', async t => {
  const assets = createProgramResources([program()])
  t.after(() => assets.dispose())
  const source = { definition: definition(), assets }
  await assert.rejects(prepareSimulation(source, { ...host(), maxPlays: 0 }), { pointer: '/maxPlays' })
  for (const cancel of [false, true]) {
    const controller = new AbortController()
    const failure = Error(cancel ? 'cancelled' : 'compile failed')
    let staged
    const setup = host(async group => {
      staged = group
      if (cancel) controller.abort(failure)
      else throw failure
    })
    await assert.rejects(
      prepareSimulation(source, { ...setup, signal: controller.signal }),
      e => e === failure,
    )
    assert.equal(staged.parent, null)
    assert.equal(staged.children.length, 0)
    assert.equal(assets.disposed, false)
  }
})

test('preparation compiles the requested targets and restores the host destination', async t => {
  const target = new RenderTarget(16, 16)
  t.after(() => target.dispose())
  const compiled = []
  let current = null
  const setup = host(async () => compiled.push(current))
  Object.assign(setup.renderer, {
    initRenderTarget() {},
    getRenderTarget: () => current,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget(value) {
      current = value
    },
  })
  const simulation = await prepareSimulation(
    { definition: definition(), programs: [program()] },
    { ...setup, targets: [null, target] },
  )
  t.after(() => simulation.dispose())
  assert.deepEqual(compiled, [null, target])
  assert.equal(current, null)
})
