import { resources } from '../fixtures/samples/resources.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { build } from 'esbuild'
import { VfxPlayer, compileEffect, EffectError } from '../../src/index.ts'
import { arc, arcProgram } from '../fixtures/samples/arc.ts'
const cwd = fileURLToPath(new URL('../../', import.meta.url))
const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8')
const impact = () => JSON.parse(read('test/fixtures/samples/sword/impact.vfx.json'))
const failure = path => e => e instanceof EffectError && e.pointer === path && e.message.includes(path)
const fresh = t => {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  return player
}

test('entry point has no Three.js, material implementation, Node or browser runtime dependency', async () => {
  const result = await build({
    absWorkingDir: cwd,
    entryPoints: ['src/index.ts'],
    treeShaking: false,
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    write: false,
    metafile: true,
  })
  const inputs = Object.keys(result.metafile.inputs)
  assert(inputs.includes('src/player.ts'))
  for (const key of inputs) assert(key.startsWith('src/'), key)
  for (const output of Object.values(result.metafile.outputs)) assert.deepEqual(output.imports, [])
})

test('plan owns immutable snapshots and no external registry handles', () => {
  const file = impact()
  const registry = structuredClone(resources)
  const plan = compileEffect(file, registry)
  const { definition: d, layers } = plan
  assert.deepEqual(d, file)
  assert.notEqual(d, file)
  assert(!Object.isFrozen(file.layers.Ring.settings))
  assert(Object.isFrozen(d.layers.Ring.settings.output.bindings.dissolve.curve))
  assert(Object.isFrozen(plan.tracks))
  assert(Object.isFrozen(layers.Ring.settings.motion))
  file.layers.Ring.settings.output.material = 'edited'
  assert.equal(layers.Ring.settings.output.material, 'M_FX_Sword_Shock')
  assert.throws(() => {
    d.id = 'other'
  }, TypeError)
  registry.materials.clear()
  registry.meshes.clear()
  assert.deepEqual(plan.resources, {
    materials: ['M_FX_Qigong_Spark', 'M_FX_Sword_Dust', 'M_FX_Sword_Shard', 'M_FX_Sword_Shock'],
    meshes: ['SM_FX_SwordDisc'],
    fields: [],
  })
  assert.deepEqual(Object.keys(layers), Object.keys(d.layers))
  assert.deepEqual(plan, compileEffect(JSON.stringify(d), resources))
  assert(!Object.hasOwn(layers.Shards, 'births'))
})

test('aim is automatic and the fire event both closes and opens tracks', t => {
  const player = fresh(t),
    aim = [1, 0, 3]
  const h = player.play(arcProgram, { bindings: { aim } })
  player.update(0)
  assert.equal(h.frame.meshes.length, 1)
  assert.deepEqual(h.frame.meshes[0].position, [1, 0, 3])
  assert.throws(
    () => h.sendEvent('fire', { id: 'flash', data: { point: 1 } }),
    failure('/events/fire/data/point'),
  )
  const info = { id: 'flash', data: { point: aim } }
  assert.equal(h.sendEvent('fire', info), true)
  h.setParameter('width', 0.23)
  aim[1] = 4
  player.update(0.04)
  assert.equal(h.frame.meshes.length, 0)
  assert.equal(h.frame.arcs.length, 1)
  assert.equal(h.frame.arcs[0].width, 0.23)
  assert.deepEqual(h.frame.arcs[0].to, [1, 0, 3])
  assert.equal(h.frame.lights.length, 1)
  assert(h.frame.lights[0].gain > 0)
  h.stop('drain')
  player.update(0.2)
  assert.equal(player.activeCount, 0)
})

test('three streams skip 50 million periods each and may close independently', t => {
  const p = compileEffect(
    {
      id: 'chain',
      signals: { begin: { point: 'point3' }, end: {} },
      layers: { Ring: impact().layers.Ring },
      timeline: { pulse: { kind: 'burst', layer: 'Ring', on: 'begin', every: 0.02, until: 'end', count: 2 } },
    },
    resources,
  )
  assert.deepEqual(p.bounds.pulse, { batches: 16, particles: 32 })
  const player = fresh(t),
    h = player.play(p)
  for (const [i, id] of ['first', 'second', 'third'].entries())
    h.sendEvent('begin', { id, data: { point: [i, 0, 0] } })
  player.update(1_000_000)
  assert.equal(h.frame.bursts.length, 48)
  assert.equal(h.frame.bursts.at(-1).index, 50_000_000)
  assert.equal(new Set(h.frame.bursts.map(b => b.id)).size, 48)
  assert.equal(h.frame.bursts[0].index, 49_999_985)
  const off = { id: 'stop', sourceEventId: 'second' }
  assert(h.sendEvent('end', off))
  player.update(0.32)
  assert.equal(h.sendEvent('end', off), false)
  assert.deepEqual([...new Set(h.frame.bursts.map(b => b.eventId))], ['first', 'third'])
  assert.equal(h.frame.bursts.length, 32)
  h.stop('drain')
  player.update(0.32)
  assert.equal(h.state, 'stopped')
})

test('the compiler validates field types and material ports before playback', () => {
  const d = impact()
  d.layers.Ring.settings.output.bindings = { dissolve: { field: 'energy' } }
  const path = '/layers/Ring/settings/output/bindings/dissolve'
  for (const [fields, at] of [
    [[], path + '/field'],
    [[{ id: 'energy', type: 'vec3' }], path],
    [Array(2).fill({ id: 'energy', type: 'float' }), '/data/fields/energy'],
  ]) {
    assert.throws(() => compileEffect(d, { ...resources, fields }), failure(at))
  }
  const r = { ...resources, fields: [{ id: 'energy', type: 'float' }] }
  assert.deepEqual(compileEffect(d, r).resources.fields, ['energy'])
  d.layers.Ring.settings.output.material = 'M_FX_Sword_Shard'
  assert.throws(() => compileEffect(d, r), failure(path))
})

test('diagnostics escape a whole source key and guard invalid JSON, cycles and sparse data', () => {
  const d = impact()
  d.layers.Ring.settings.motion['shape/kind~'] = 0
  assert.throws(() => compileEffect(d, resources), failure('/layers/Ring/settings/motion/shape~1kind~0'))
  const x = structuredClone(arc)
  x.layers.guide.inputs.position = x
  assert.throws(() => compileEffect(x), failure('/layers/guide/inputs/position'))
  assert.throws(() => compileEffect(']'), failure(''))
  const sparse = structuredClone(arc)
  delete sparse.layers.bolt.inputs.from[1]
  assert.throws(() => compileEffect(sparse), failure('/layers/bolt/inputs/from/1'))
  assert.throws(() => compileEffect({ ...arc, ['tilde~/']: false }), failure('/tilde~0~1'))
})

const cli = (args, input) =>
  spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'check.mjs', ...args], {
    cwd,
    input,
    encoding: 'utf8',
  })
test('CLI checks a list, stdin and resource errors with machine-readable diagnostics', () => {
  const files = [
    'test/fixtures/samples/sword/impact.vfx.json',
    'test/fixtures/samples/charge/core.vfx.json',
    'test/fixtures/samples/charge/muzzle.vfx.json',
  ]
  const good = cli(['--library', 'test/fixtures/samples/resources.json', ...files, '-'], JSON.stringify(arc))
  assert.equal(good.status, 0, good.stderr + good.stdout)
  const [sword, core, muzzle, bolt] = JSON.parse(good.stdout)
  assert.equal(sword.layers.spark, 'emitter')
  assert.equal(sword.perActivation.sparks.particles, 16)
  assert.equal(core.duration, null)
  assert.equal(muzzle.duration, 1.6)
  assert.equal(bolt.id, 'arc')
  const bad = cli(
    ['--library', 'test/fixtures/samples/resources.json', files[0], '-'],
    JSON.stringify({ ...arc, typo: 0 }),
  )
  assert.equal(bad.status, 1, bad.stderr)
  const list = JSON.parse(bad.stdout)
  assert(list[0].ok && !list[1].ok)
  assert.equal(list[1].pointer, '/typo')
  const error = cli(['--library', files[0], files[0]])
  assert.equal(error.status, 2)
  assert.equal(JSON.parse(error.stderr).ok, false)
})
test('CLI checks raw Universal libraries and rejects malformed program descriptions at the source key', t => {
  const check = file => cli(['--library', file, '-'], JSON.stringify(arc))
  const raw = check('test/fixtures/samples/charge/assets/library.json')
  assert.equal(raw.status, 0, raw.stderr)
  const dir = fs.mkdtempSync(join(tmpdir(), 'threert-check-')),
    file = join(dir, 'library.json')
  t.after(() => {
    fs.rmSync(file, { force: true })
    fs.rmdirSync(dir)
  })
  function rejects(key, source, pointer) {
    fs.writeFileSync(file, JSON.stringify({ materials: { [key]: source }, meshes: {} }))
    const rejected = check(file)
    assert.equal(rejected.status, 2, rejected.stdout)
    assert.equal(JSON.parse(rejected.stderr).pointer, pointer)
  }
  const look = JSON.parse(read('test/fixtures/samples/charge/assets/library.json')).materials
    .M_FX_Qigong_Shell
  rejects('bad~/name', look, '/materials/bad~0~1name/id')
  rejects(look.id, { ...look, queue: 5001 }, '/materials/' + look.id + '/queue')
  const spec = resources.materials.get('M_FX_Qigong_Shell')
  for (const [edit, path] of [
    [d => delete d.render, 'render'],
    [d => (d.render.depthTest = true), 'render/depthTest'],
    [d => (d.queue = d.render.queue), 'queue'],
    [d => delete d.requirements.outputs, 'requirements/outputs'],
    [d => (d.requirements.semantics = ['unknown']), 'requirements/semantics/0'],
  ]) {
    const copy = structuredClone(spec)
    edit(copy)
    rejects(copy.id, copy, '/materials/' + copy.id + '/' + path)
  }
})
test('play fails early for malformed host inputs and frees a rejected output', t => {
  const player = fresh(t)
  const p = compileEffect({
    id: 'marker',
    layers: { m: { type: 'mesh' } },
    timeline: { m: { kind: 'window', layer: 'm' } },
  })
  let disposed = 0
  for (const [options, where] of [
    [null, ''],
    [{ bindings: null }, '/bindings'],
    [{ parameters: [] }, '/parameters'],
    [{ paramters: {} }, '/paramters'],
    [{ createOutput: true }, '/createOutput'],
    [{ createOutput: () => ({}) }, '/createOutput/dispose'],
    [
      {
        createOutput: () => ({
          dispose() {
            disposed++
          },
        }),
      },
      '/createOutput/update',
    ],
  ])
    assert.throws(() => player.play(p, options), failure(where))
  assert.equal(disposed, 1)
  assert.equal(player.activeCount, 0)
})
