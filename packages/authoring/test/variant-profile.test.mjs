import { project } from './projection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  variantProfileSchema,
  executionLimitKeys,
  variantBudgetKeys,
  shaderBudgetKeys,
} from '@threert/authoring'
import {
  captureVariantProfile,
  executionLimitKeys as limits,
  variantBudgetKeys as logical,
  shaderBudgetKeys as measured,
} from '@threert/vfx'

const file = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const validate = new Ajv2020({ strict: true }).compile(project(variantProfileSchema))
const pairs = names => Object.fromEntries(names.map((key, i) => [key, i]))
test('one device limit list and budget vocabulary reach Zod, JSON and the WebGPU player', () => {
  assert.deepEqual(executionLimitKeys, limits)
  assert.deepEqual(variantBudgetKeys, logical)
  assert.deepEqual(shaderBudgetKeys, measured)
  const tier = {
    id: 'Fine',
    requires: { webgpu: true, compute: true, ...pairs(limits) },
    materialBudget: {
      each: { transparentDraws: 6 },
      materials: { Bright: { wgslBytes: 8192, drawsPerTarget: 3 } },
    },
    materials: { Glow: 'Bright' },
    keepLayers: { Orb: ['core', 'trail'] },
    shaderBudget: pairs(measured),
    variantBudget: pairs(logical),
  }
  for (const p of [
    file('../../vfx/test/tempered/device.json'),
    { entries: ['Orb'] },
    { tiers: [tier] },
    { tier: 'Fine', tiers: [tier, { id: 'Plain' }] },
  ]) {
    assert(validate(p), JSON.stringify(validate.errors))
    assert.deepEqual(variantProfileSchema.parse(p), captureVariantProfile(p))
  }
})
test('tier and entry rejection preserves the field location across tools', () => {
  function reject(input, at, shape = true) {
    if (shape) assert(!validate(input), 'Schema accepted ' + JSON.stringify(input))
    const result = variantProfileSchema.safeParse(input)
    assert(!result.success)
    assert(
      result.error.issues.some(i => i.path.join('/') === at),
      JSON.stringify(result.error.issues),
    )
    assert.throws(() => captureVariantProfile(input), { pointer: '/variantProfile' + (at ? '/' + at : '') })
  }
  reject({}, '')
  reject({ entries: [] }, 'entries')
  reject({ entries: ['Dust', 'Dust'] }, 'entries/1')
  reject({ tier: 'Large', entries: ['Dust'] }, 'tier')
  reject({ tiers: [{ id: 'Large' }, { id: 'Large' }] }, 'tiers/1/id')
  reject({ tiers: [{ id: 'Large' }], tier: 'Small' }, 'tier', false)
  const one = opts => ({ tiers: [{ id: 'Detail', ...opts }] })
  reject(one({ requires: { compute: 1 } }), 'tiers/0/requires/compute')
  reject(one({ requires: { maxVertexAttributes: -1 } }), 'tiers/0/requires/maxVertexAttributes')
  reject(one({ shaderBudget: { wgslBytes: 0.25 } }), 'tiers/0/shaderBudget/wgslBytes')
  reject(one({ variantBudget: { pipelines: -1 } }), 'tiers/0/variantBudget/pipelines')
  reject(one({ materialBudget: { each: { draws: -1 } } }), 'tiers/0/materialBudget/each/draws')
  reject(
    one({ materialBudget: { materials: { Dust: { drawsPerTarget: 0.5 } } } }),
    'tiers/0/materialBudget/materials/Dust/drawsPerTarget',
  )
  reject(one({ keepLayers: {} }), 'tiers/0/keepLayers')
  reject(one({ keepLayers: { Orb: [] } }), 'tiers/0/keepLayers/Orb')
  reject(one({ keepLayers: { Orb: ['Core', 'Core'] } }), 'tiers/0/keepLayers/Orb/1')
  reject(one({ keepLayers: { Orb: ['3invalid'] } }), 'tiers/0/keepLayers/Orb/0')
  reject(one({ materials: { Big: 'Big' } }), 'tiers/0/materials/Big', false)
  reject(one({ materials: { A: 'B', B: 'C' } }), 'tiers/0/materials/A', false)
  assert(!variantProfileSchema.safeParse(one({ variantBudget: { pipline: 4 } })).success)
  assert(!validate(one({ shaderBudget: { piplines: 3 } })))
})
