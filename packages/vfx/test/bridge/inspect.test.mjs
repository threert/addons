import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const effect = {
  id: 'Pulse',
  duration: 1,
  layers: { orb: { type: 'mesh' } },
  timeline: { orb: { kind: 'window', layer: 'orb', duration: 1 } },
}
const tool = fileURLToPath(new URL('../../check.mjs', import.meta.url))
const script = { play: { seed: 7 }, frames: [{ dt: 0.25 }, { dt: 0.125 }] }
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'threert-inspect-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const save = (f, v) => writeFileSync(join(cwd, f), Buffer.isBuffer(v) ? v : JSON.stringify(v))
  const run = (args, status = 0, input) => {
    const result = spawnSync(process.execPath, [tool, ...args], {
      cwd,
      encoding: 'utf8',
      input: JSON.stringify(input),
    })
    assert.equal(result.status, status, result.stderr || result.stdout)
    return JSON.parse(status === 2 ? result.stderr : result.stdout)
  }
  save('effect.json', effect)
  save('script.json', script)
  return { save, run }
}
test('explain offline and replay the emitted report as a file or stdin, reporting exact field drift', t => {
  const { save, run } = fixture(t)
  const report = run(['--playback', 'script.json', '--explain', 'effect.json'])
  const [{ explanation, playback }] = report
  assert.equal(explanation.device, 'offline')
  assert.equal(explanation.effects[0].layers[0].pointer, '/layers/orb')
  assert.equal(playback.frames[1].play.frame.time, 0.375)
  assert(run(['--compare', '-', 'effect.json'], 0, report)[0].comparison.equal)
  playback.frames[0].play.frame.time = 4
  save('reference.json', playback)
  const [{ ok, comparison }] = run(['--compare', 'reference.json', 'effect.json'], 1)
  assert.equal(ok, false)
  assert.equal(comparison.count, 1)
  assert.equal(comparison.differences[0].pointer, '/frames/0/play/frame/time')
})
test('explicit profiles, root selection and machine readable errors', t => {
  const { save, run } = fixture(t)
  save('b.json', { ...effect, id: 'Other' })
  save('caps.json', { capabilities: { webgpu: true, compute: true }, maxPlays: 2 })
  const results = run([
    '--device',
    'caps.json',
    '--target',
    'Other',
    '--copies',
    '4',
    'b.json',
    'effect.json',
  ])
  assert.equal(results.length, 1)
  assert.equal(results[0].explanation.maxPlays, 4)
  assert.equal(results[0].explanation.device, 'supplied')
  assert.equal(results[0].estimate.device, 'supplied')
  const [e] = run(['--explain', '-'], 1, { ...effect, oops: true })
  assert.equal(e.pointer, '/oops')
  assert(e.fix && e.message && e.code)
  assert.equal(run(['--explain', '--target', 'absent', 'b.json'], 2).pointer, '/target')
  save('bad-caps.json', { maxPlays: null })
  assert.equal(run(['--device', 'bad-caps.json', 'effect.json'], 2).pointer, '/execution/maxPlays')
  run(['--device', '', 'effect.json'], 2)
  run(['--playback', '-', '-'], 2)
  run(['--playback', 'script.json', '--compare', 'b.json', 'effect.json'], 2)
})
test('a PowerShell redirected sword replay retains contact deduplication, samples and drain', t => {
  const { save, run } = fixture(t)
  const sample = p => fileURLToPath(new URL('../fixtures/samples/' + p, import.meta.url))
  const args = ['--library', sample('resources.json'), sample('sword/impact.vfx.json')]
  const report = run(['--playback', sample('sword/contact.playback.json'), ...args])
  const { frames } = report[0].playback
  assert.deepEqual(frames[2].accepted, [null, true, false])
  assert.equal(frames[2].play.frame.bursts.length, 4)
  assert.equal(frames.at(-1).play.state, 'stopped')
  save('snapshot.json', Buffer.from('\uFEFF' + JSON.stringify(report), 'utf16le'))
  const [verified] = run(['--compare', 'snapshot.json', ...args])
  assert(verified.ok && verified.comparison.equal)
})
