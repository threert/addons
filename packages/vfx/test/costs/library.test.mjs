import test from 'node:test'
import assert from 'node:assert/strict'
import { definition, program } from '../bindings/fixture.ts'
import {
  compileLibrary,
  planLibraryExecution,
  planMaterialVariants,
  ParameterCollection,
  runPlayback,
  comparePlayback,
} from '../../src/index.ts'
import { projectExecutionProfiles } from '../../src/authoring.ts'
import { validateGlobals } from '../../src/parameters.ts'
const resources = { materials: new Map([['Probe', program().spec]]), meshes: new Set(['Quad']) }
const device = { pool: { mode: 'required' }, capabilities: { webgpu: true, compute: true } }
function emitter(id, shape = { kind: 'sprite' }) {
  const doc = definition(3, { material: 'Probe', shape })
  doc.id = id
  delete doc.layers.unit.settings.motion.velocity
  return doc
}

const duet = { id: 'Duet', finish: 'idle', parts: { left: { effect: 'First' }, right: { effect: 'First' } } }
const compile = (...roots) => [...compileLibrary(roots, resources).values()]
test('duplicate children share one shader budget and bad roots fail before planning', () => {
  const first = emitter('First')
  const roots = compile(duet, first, emitter('Second', { kind: 'stretched', length: 0.2, speed: 1 }))
  const variants = planMaterialVariants(roots)
  assert.equal(variants.uses, 2)
  assert.equal(variants.costs.instances, 6)
  assert.equal(variants.shaders, 2)
  assert.equal(planMaterialVariants([roots[0]], { shaders: 1 }).uses, 1)
  assert.throws(() => planMaterialVariants(roots, { shaders: 1 }), { pointer: '/variantBudget/shaders' })
  assert.throws(() => compile(first, { ...emitter('Bad'), misspelled: false }), {
    pointer: '/effects/Bad/misspelled',
  })
  assert.throws(() => compile(first, first), { pointer: '/effects/1/id' })
  assert.throws(() => compile(duet), { pointer: '/effects/Duet/parts/left/effect' })
})
test('nested device hints and a single pool allocation apply to all roots', () => {
  const mesh = { kind: 'mesh', mesh: 'Quad' }
  const first = emitter('First', mesh)
  const roots = compileLibrary([duet, first, emitter('Second')], resources)
  const profile = {
    ...device,
    vertices: { 'left/unit/main': 8, 'right/unit': 5, unit: 4 },
    attributes: { Quad: ['position', 'uv', 'normal'] },
    streams: { Quad: { position: 'vec3' } },
  }
  const plans = planLibraryExecution([...roots.values()], profile)
  const emitters = plans.roots.get(roots.get('Duet'))
  assert.equal(emitters['left/unit'].cost.vertices, 8)
  assert.equal(emitters['right/unit'].cost.vertices, 5)
  const shared = plans.roots.get(roots.get('First')).unit.pool
  assert.equal(shared.slots, 2)
  assert.equal(emitters['left/unit'].pool.storageBytes, shared.storageBytes)
  const only = roots.get('First')
  const standalone = planLibraryExecution([only], device).roots.get(only).unit.pool
  assert.equal(standalone.slots, 1)
  assert.ok(standalone.storageBytes < shared.storageBytes)
  const maxBytes = standalone.storageBytes,
    pair = compile(first, emitter('Third', mesh))
  const plan = pool => planLibraryExecution(pair, { ...device, pool: { mode: 'auto', maxBytes, ...pool } })
  const outputs = p =>
    planMaterialVariants(pair, undefined, p.pools)
      .groups.map(g => g.output)
      .sort()
  assert.deepEqual(outputs(plan({ stateless: false })), ['mesh', 'pool'])
  assert.deepEqual(outputs(plan({})), ['stateless'])
  assert.throws(() => plan({ mode: 'required' }), { pointer: '/pool/maxBytes' })
  assert.throws(() => projectExecutionProfiles(roots, { vertices: { 'unlinked/output': 6 } }), {
    pointer: '/execution/vertices/unlinked~1output',
  })
})
test('host compatibility checks and replay inputs have independent lifetimes', () => {
  const doc = emitter('First'),
    decl = { type: 'float', unit: 'ratio', range: [0, 1], default: 0.1 }
  doc.params = { power: { ...decl, global: 'Gain', read: 'live' } }
  doc.layers.unit.settings.output.bindings = { amount: { param: 'power' } }

  const [first] = compile(doc)
  assert.throws(() => validateGlobals(first), { pointer: '/params/power/global' })
  assert.throws(() => new ParameterCollection({ Gain: { ...decl, default: 2 } }))
  validateGlobals(first, new ParameterCollection({ Gain: decl }))
  const frames = [{ dt: 0.1 }, { dt: 0.1, commands: [{ op: 'globals', values: { Gain: 0.25 } }] }]
  const script = { globals: { Gain: { ...decl, default: 0.75 } }, frames }

  const playback = structuredClone(runPlayback(first, script))
  assert.deepEqual(
    playback.frames.map(f => f.play.frame.parameters.power),
    [0.75, 0.25],
  )
  assert(comparePlayback(first, playback).equal)
  playback.frames[0].play.frame.time = 42
  assert.equal(comparePlayback(first, playback).differences[0].pointer, '/frames/0/play/frame/time')
  assert.throws(() => runPlayback(first, { frames: [{ dt: 0.1 }] }), { pointer: '/play/params/power/global' })
})
