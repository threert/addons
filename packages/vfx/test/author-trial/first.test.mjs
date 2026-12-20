import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { authors, here, trial } from './cases.mjs'
import { link, report } from '@threert/authoring/link'

const expected = { aurora: 'AuroraVortex', ink: 'InkChrysanthemum', frost: 'FrostShatter' }
for (const name of authors)
  test(name + ' links as a GPU emitter library without custom code', () => {
    const { document, emitters, globals, assets, bindings } = trial(name)
    const dir = join(here, name)
    assert.deepEqual(readdirSync(dir), ['First.library.json'])
    assert.equal(document.effects.length, 1)
    assert.equal(document.effects[0].id, expected[name])
    assert.equal(globals.length, 1)
    assert(assets.length && emitters.length && bindings.length)
    const device = JSON.parse(readFileSync(join(here, '../tempered/webgpu.json'), 'utf8'))
    const output = report(link(document), { device })
    const plans = Object.values(output.effects[expected[name]].execution)
    assert.equal(plans.length, emitters.length)
    assert(plans.every(t => t.pool.path === 'pool'))
    assert(
      Object.values(document.materials).every(
        item => item.source.format === 'threert.material-composition/1',
      ),
    )
  })
