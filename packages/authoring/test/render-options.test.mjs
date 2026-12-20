import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import { blendStates, librarySchema, materialRenderOptionsSchema } from '@threert/authoring'
import { link, report } from '@threert/authoring/link'
import { checkRenderOptions as checkCatalog } from '@threert/materials/authoring'
import { checkRenderOptions as checkRuntime } from '@threert/vfx/authoring'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const accepts = new Ajv2020({ strict: true }).compile(read('../schemas/library.schema.json'))
const foundry = read('../../../examples/foundry/foundry.library.json')
function document(options = {}) {
  const doc = structuredClone(foundry)
  doc.materials.plasma = { source: doc.materials.plasma.source, ...options }
  doc.materials.basalt = { source: doc.materials.basalt.source }
  return doc
}
const all = {
  blend: { color: blendStates.additive.color, alpha: blendStates.max.alpha },
  side: 'back',
  depthTest: 'greater-equal',
  depthWrite: true,
  colorWrite: false,
  depthBias: { factor: -1.75, units: 3 },
  queue: 3012,
}
const fail = (path, message) => {
  throw Object.assign(new Error(message), { path })
}

test('all subsets of the seven render overrides stay sparse in the document', () => {
  const fields = Object.entries(all)
  for (let mask = 0; mask < 2 ** fields.length; mask++) {
    const render = Object.fromEntries(fields.filter((_, i) => mask & (1 << i)))
    const doc = document({ render })
    assert(accepts(doc), JSON.stringify(accepts.errors))
    assert.deepEqual(materialRenderOptionsSchema.parse(render), render)
    assert.deepEqual(librarySchema.parse(doc).materials.plasma.render, render)
    for (const check of [checkCatalog, checkRuntime]) check(render, '/render', fail)
  }
})

test('only declared draw settings can override a material program', () => {
  const invalid = [
    null,
    [],
    false,
    'opaque',
    { foo: 0 },
    { alpha: 'native' },
    { colorSpace: 'linear-srgb' },
    { coverage: 'alpha' },
    { coveragePresets: ['cutout'] },
    { localTime: true },
    { resources: [] },
    { displacement: 0 },
    { queue: -1 },
    { queue: 0.5 },
    { queue: 5001 },
    { blend: 'additive' },
    { blend: { color: all.blend.color } },
    { blend: { ...all.blend, alpha: { ...all.blend.alpha, dstFactor: 'zero' } } },
    { side: 'both' },
    { depthTest: true },
    { depthWrite: 0 },
    { colorWrite: 'all' },
    { depthBias: null },
    { depthBias: { units: 1 } },
    { depthBias: { factor: 1, units: 0.25 } },
    { depthBias: { factor: 1, units: 2147483648 } },
    { depthBias: { factor: 1e39, units: 1 } },
    { depthBias: { factor: 0, units: 0, clamp: 0 } },
  ]
  for (const render of invalid) {
    const doc = document({ render })
    assert.equal(accepts(doc), false, JSON.stringify(render))
    assert.equal(materialRenderOptionsSchema.safeParse(render).success, false)
    assert.equal(librarySchema.safeParse(doc).success, false)
    for (const check of [checkCatalog, checkRuntime])
      assert.throws(
        () => check(render, '/render', fail),
        error => error.path?.startsWith('/render'),
      )
  }
  assert(!librarySchema.safeParse(document({ render: undefined })).success)
  for (const key of Object.keys(all)) {
    const render = { [key]: undefined }
    assert(!librarySchema.safeParse(document({ render })).success)
    for (const check of [checkCatalog, checkRuntime])
      assert.throws(() => check(render, '/render', fail), { path: '/render/' + key })
  }
})

test('a material reference rejects misplaced alpha and queue even beside valid overrides', () => {
  for (const old of [
    { alpha: 'native' },
    { alpha: 'blend' },
    { queue: 2000 },
    { queue: 3010, render: { queue: 3010 } },
  ]) {
    const doc = document(old)
    assert.equal(accepts(doc), false)
    assert.throws(
      () => link(doc),
      error => {
        const issue = error.issues?.[0]
        return (
          issue?.code === 'unrecognized_keys' &&
          issue.keys.includes(Object.keys(old)[0]) &&
          issue.path.join('/') === 'materials/plasma'
        )
      },
    )
  }
})

test('linking resolves pass defaults and explicit overrides for presets and layered instances', () => {
  const base = link(document())
  for (const [render, pass = {}] of [
    [{}],
    [{ queue: 0 }],
    [{ depthBias: { factor: 0, units: 0 } }],
    [
      { blend: 'opaque', depthTest: false },
      { coverage: 'solid', depthWrite: true, queue: 2000 },
    ],
    [{ blend: blendStates.straight }, { coverage: 'alpha', depthWrite: false, queue: 3000 }],
    [all, { coverage: 'alpha' }],
  ]) {
    const doc = document({ render })
    doc.materials.basalt.render = render
    const linked = link(doc),
      summary = report(linked)
    for (const [name, effect] of [
      ['plasma', 'HeatedPair'],
      ['basalt', 'CoolingStone'],
    ]) {
      const expected = { ...base.plans.get(name).spec.render, ...pass, ...render }
      assert.deepEqual(linked.document.materials[name].render, render)
      assert.deepEqual(linked.plans.get(name).spec.render, expected)
      assert.deepEqual(linked.effects.get(effect).materialPlan.specs[name].render, expected)
      assert.deepEqual(summary.materials[name].render, expected)
    }
  }
})
