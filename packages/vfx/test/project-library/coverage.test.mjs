import test from 'node:test'
import assert from 'node:assert/strict'
import { groups, measure } from './cases.mjs'

const device = { mode: 'required', eventCapacity: 4096, maxActivations: 1 }
const libraries = groups()
test('all original effects can be planned, with shared children counted once for residency', () => {
  const original = JSON.stringify(libraries.map(l => l.docs))
  const reports = libraries.map(g => measure(g, device))
  const rows = reports.flatMap(g => g.results)
  assert.equal(rows.length, 27)
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length)
  assert.deepEqual(
    rows
      .filter(r => !r.emitters)
      .map(r => r.id)
      .sort(),
    ['FX_Thunder_Strike', 'FX_Thunder_Terrain'],
  )
  assert.equal(
    rows.reduce((n, r) => n + r.emitters, 0),
    357,
  )
  assert.equal(
    rows.reduce((n, r) => n + r.views, 0),
    502,
  )
  assert.equal(
    reports.reduce((n, r) => n + r.unique, 0),
    200,
  )
  for (const lib of reports) {
    assert.equal(lib.unique, lib.resident, lib.id)
    for (const r of lib.results) {
      assert.equal(r.selected, r.emitters, r.id)
      assert.deepEqual(r.fallback, [])
    }
  }
  assert.equal(JSON.stringify(libraries.map(l => l.docs)), original)
  const [, team, wake] = libraries.map(c => c.libs[0])
  const keys = Object.keys(wake.materials)
  assert.equal(keys.length, 3)
  for (const k of keys) assert.notEqual(team.materials[k].intensity, wake.materials[k].intensity)
})
test('independent blade histories spend the shared budget after emitter reservations', () => {
  const base = libraries[0],
    report = measure(base, device)
  assert.equal(report.ribbons.path, 'gpu')
  assert(report.ribbons.deviceBytes > 0)
  const maxBytes = report.bytes + report.ribbons.deviceBytes
  assert.equal(measure(base, { ...device, maxBytes }).ribbons.path, 'gpu')
  assert.throws(() => measure(base, { ...device, maxBytes: maxBytes - 1 }), { pointer: '/pool/maxBytes' })
  const partial = measure(base, { ...device, mode: 'auto', stateless: false, maxBytes: maxBytes - 1 })
  assert.equal(partial.ribbons.path, 'standard')
  assert.equal(partial.ribbons.pointer, '/pool/maxBytes')
  assert.equal(partial.resident, report.resident)
  const automatic = measure(base, { ...device, mode: 'auto', maxBytes: maxBytes - 1 })
  assert.equal(automatic.ribbons.path, 'gpu')
  assert(automatic.bytes < partial.bytes)
  assert.equal(automatic.stateless + automatic.resident, automatic.unique)
  assert(automatic.results.every(r => r.selected === r.emitters && !r.fallback.length))
})
