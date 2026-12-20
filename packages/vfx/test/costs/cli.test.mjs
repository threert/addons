import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition, program } from '../bindings/fixture.ts'

const cli = fileURLToPath(new URL('../../check.mjs', import.meta.url))
const library = { materials: { Probe: program().spec }, meshes: {} }
const device = { pool: { mode: 'required' }, capabilities: { webgpu: true, compute: true } }
function emitter(id, shape = { kind: 'sprite' }) {
  const doc = definition(3, { material: 'Probe', shape })
  doc.id = id
  delete doc.layers.unit.settings.motion.velocity
  return doc
}
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'threert-costs-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const save = (file, json) => writeFileSync(join(cwd, file), JSON.stringify(json))
  function run(args, status = 0, input) {
    const r = spawnSync(process.execPath, [cli, '--library', 'lib', '--costs', ...args], {
      cwd,
      encoding: 'utf8',
      input: JSON.stringify(input),
      maxBuffer: 4 * 1024 * 1024,
    })
    assert.equal(r.status, status, r.stderr || r.stdout.slice(0, 700))
    return JSON.parse(status === 2 ? r.stderr : r.stdout)
  }
  save('lib', library)
  save('first', emitter('First'))
  save('second', emitter('Second', { kind: 'stretched', length: 0.2, speed: 1 }))
  save('duet', {
    id: 'Duet',
    finish: 'idle',
    parts: { left: { effect: 'First' }, right: { effect: 'First' } },
  })
  return { save, run }
}
test('CLI checks the union of roots and shared parts, or the selected root and dependencies', t => {
  const { run, save } = fixture(t)
  const files = ['duet', 'first', 'second']
  const all = run(files)
  assert.deepEqual(
    all.reports.map(r => r.id),
    ['Duet', 'First', 'Second'],
  )
  assert.equal(all.variants.uses, 2)
  assert.equal(all.variants.costs.instances, 6)
  assert.equal(all.variants.shaders, 2)
  save('limits', { variantBudget: { shaders: 1 } })
  const a = run(['--device', 'limits', '--target', 'Duet', ...files])
  assert.ok(a.ok)
  assert.equal(a.reports.length, 1)
  assert.equal(a.variants.uses, 1)
  assert.equal(a.variants.groups[0].sites[0].effect, 'First')
  const failed = run(['--device', 'limits', '--plan', ...files], 1)
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'variant-limit')
  assert.equal(failed.pointer, '/variantBudget/shaders')
  assert.ok(failed.reports.every(r => r.ok && !r.estimate && !r.explanation))
  assert.ok(!('variants' in failed))
})
test('nested device hints and a single pool allocation budget apply to the complete library', t => {
  const { run, save } = fixture(t)
  const mesh = { kind: 'mesh', mesh: 'Quad' }
  save('lib', { ...library, meshes: { Quad: {} } })
  save('first', emitter('First', mesh))
  save('profile', {
    ...device,
    vertices: { 'left/unit/main': 8, 'right/unit': 5, unit: 4 },
    attributes: { Quad: ['position', 'uv', 'normal'] },
    streams: { Quad: { position: 'vec3' } },
  })
  const result = run(['--device', 'profile', '--plan', 'duet', 'first', 'second'])
  assert.equal(result.variants.groups[0].output, 'pool')
  const emitters = result.reports[0].estimate.emitters
  assert.equal(emitters['left/unit'].cost.vertices, 8)
  assert.equal(emitters['right/unit'].cost.vertices, 5)
  const shared = result.reports[1].estimate.emitters.unit.pool
  assert.equal(shared.slots, 2)
  assert.equal(emitters['left/unit'].pool.storageBytes, shared.storageBytes)
  save('profile', device)
  const standalone = run(['--device', 'profile', '--plan', 'first']).reports[0].estimate.emitters.unit.pool
  assert.equal(standalone.slots, 1)
  assert.ok(standalone.storageBytes < shared.storageBytes)
  const maxBytes = standalone.storageBytes
  save('third', emitter('Third', mesh))
  save('profile', { ...device, pool: { mode: 'auto', stateless: false, maxBytes } })
  const limited = run(['--device', 'profile', 'first', 'third'])
  assert.deepEqual(limited.variants.groups.map(g => g.output).sort(), ['mesh', 'pool'])
  save('profile', { ...device, pool: { mode: 'auto', maxBytes } })
  const automatic = run(['--device', 'profile', '--plan', 'first', 'third'])
  assert.deepEqual(
    automatic.variants.groups.map(g => g.output),
    ['stateless'],
  )
  assert.ok(automatic.reports.every(r => r.estimate.emitters.unit.pool.path === 'stateless'))
  save('profile', { ...device, pool: { mode: 'required', maxBytes } })
  const blocked = run(['--device', 'profile', 'first', 'third'], 1)
  assert.equal(blocked.pointer, '/pool/maxBytes')
  assert.ok(!blocked.variants)
  save('profile', { vertices: { 'unlinked/output': 6 } })
  assert.equal(
    run(['--device', 'profile', 'first', 'third'], 1).pointer,
    '/execution/vertices/unlinked~1output',
  )
})
test('invalid entries never produce partial costs', t => {
  const { run, save } = fixture(t)
  save('bad', { ...emitter('Bad'), misspelled: false })
  const invalid = run(['first', 'bad'], 1)
  assert.equal(invalid.pointer, '/effects/Bad/misspelled')
  assert.equal(invalid.reports[1].pointer, '/misspelled')
  assert.equal(invalid.variants, undefined)
  assert.equal(run(['first', 'first'], 1).pointer, '/effects/1/id')
  assert.equal(run(['duet'], 1).pointer, '/effects/Duet/parts/left/effect')
  assert.equal(run(['--target', 'absent', 'first'], 2).pointer, '/target')
})
test('library global declarations validate host compatibility while scripts own their values and compare independently', t => {
  const { run, save } = fixture(t)
  const doc = emitter('First'),
    decl = { type: 'float', unit: 'ratio', range: [0, 1], default: 0.1 }
  doc.params = { power: { ...decl, global: 'Gain', read: 'live' } }
  doc.layers.unit.settings.output.bindings = { amount: { param: 'power' } }
  save('first', doc)
  const plain = run(['first'], 1)
  assert.equal(plain.pointer, '/params/power/global')
  assert.equal(plain.code, 'invalid-binding')
  save('lib', { ...library, globals: { Gain: { ...decl, default: 2 } } })
  assert.equal(run(['first'], 2).pointer, '/globals/Gain/default')
  save('lib', { ...library, globals: { Gain: { ...decl, range: [0, 2] } } })
  assert.equal(run(['duet', 'first'], 1).pointer, '/effects/First/params/power/global')
  save('lib', { ...library, globals: { Gain: decl } })
  assert.ok(run(['first']).ok)
  const frames = [{ dt: 0.1 }, { dt: 0.1, commands: [{ op: 'globals', values: { Gain: 0.25 } }] }]
  const script = { globals: { Gain: { ...decl, default: 0.75 } }, frames }
  save('play', script)
  const args = ['--target', 'First', 'duet', 'first']
  const report = run(['--playback', 'play', ...args])
  const observations = report.reports[0].playback.frames
  assert.deepEqual(
    observations.map(f => f.play.frame.parameters.power),
    [0.75, 0.25],
  )
  assert.ok(run(['--compare', '-', ...args], 0, report).reports[0].comparison.equal)
  observations[0].play.frame.time = 42
  const drift = run(['--compare', '-', ...args], 1, report)
  assert.deepEqual([drift.ok, drift.pointer, drift.variants], [false, '/frames/0/play/frame/time', undefined])
  save('play', { frames: [{ dt: 0.1 }] })
  assert.equal(run(['--playback', 'play', ...args], 1).pointer, '/play/params/power/global')
})
