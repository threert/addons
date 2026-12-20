import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  materialProgramSchema,
  materialRenderState,
  bindingsFor,
  materialCompatibility,
} from '@threert/authoring'
import { snapshotSpec } from '@threert/vfx'

const ajv = new Ajv2020({ strict: true })
const accepts = ajv.compile(
  JSON.parse(readFileSync(new URL('../schemas/material-program.schema.json', import.meta.url))),
)
const amount = {
  type: 'float',
  unit: 'ratio',
  mode: 'absolute',
  min: 0,
  max: 1,
  default: 0.7,
  stage: 'fragment',
  animatable: true,
}
function descriptor(domain) {
  const screen = domain === 'screen',
    warp = domain === 'distortion'
  return {
    id: 'Cinder',
    family: 'Composition',
    variant: 'Flow',
    domain,
    dependencies: ['Fire', 'Foam', 'Mask'],
    requirements: {
      attributes: ['position'],
      outputs: ['mesh'],
      semantics: ['screenUV', ...(warp ? ['eyeDepth'] : [])],
      lighting: 'unlit',
      ...(!screen && { sceneDepth: true }),
      ...(warp && { sceneColor: true }),
    },
    render: materialRenderState({ depthTest: screen ? 'always' : 'less-equal', depthWrite: false }),
    parameters: { amount: { ...amount } },
    ports: ['amount'],
  }
}
function reject(spec, pointer, structural = true) {
  const res = materialProgramSchema.safeParse(spec)
  if (structural) assert.equal(accepts(spec), false, 'JSON schema missed ' + pointer)
  assert.equal(res.success, false)
  assert(
    res.error.issues.some(issue => issue.path.join('/') === pointer),
    JSON.stringify(res.error.issues),
  )
  assert.throws(() => snapshotSpec(spec), { pointer: '/material/' + pointer })
}
test('JSON schema, Zod and the portable player agree on valid scene programs and illegal projection states', () => {
  for (const domain of ['screen', 'decal', 'distortion']) {
    const p = descriptor(domain)
    assert(accepts(p), JSON.stringify(accepts.errors))
    assert.deepEqual(materialProgramSchema.parse(p), snapshotSpec(p))
    const wrong = (fn, pointer) => {
      const q = structuredClone(p)
      fn(q)
      reject(q, pointer)
    }
    wrong(q => (q.render.depthWrite = true), 'render/depthWrite')
    wrong(q => (q.render.colorWrite = false), 'render/colorWrite')
    wrong(q => (q.requirements.lighting = 'lit'), 'requirements/lighting')
    wrong(q => (q.requirements.semantics = []), 'requirements/semantics')
    if (domain !== 'screen') wrong(q => delete q.requirements.sceneDepth, 'requirements/sceneDepth')
    if (domain === 'distortion') {
      wrong(q => (q.requirements.sceneColor = false), 'requirements/sceneColor')
      wrong(q => (q.requirements.semantics = ['screenUV']), 'requirements/semantics')
    } else {
      wrong(q => (q.requirements.customVaryings = 1), 'requirements/customVaryings')
      wrong(q => q.requirements.outputs.push('sprite'), 'requirements/outputs')
      wrong(q => q.requirements.attributes.push('normal'), 'requirements/attributes')
      wrong(q => (q.parameters.amount.stage = 'both'), 'parameters/amount/stage')
      wrong(q => (q.render.displacement = 0.5), 'render/displacement')
    }
    if (domain === 'screen') {
      wrong(q => (q.render.depthTest = false), 'render/depthTest')
      wrong(q => (q.render.side = 'back'), 'render/side')
      for (const name of ['worldNormal', 'eyeDepth', 'worldPosition'])
        wrong(q => q.requirements.semantics.push(name), 'requirements/sceneDepth')
    }
  }
})
test('dependency lists and interpolator counts are explicit, sorted and immutable', () => {
  const p = descriptor('surface')
  p.requirements.customVaryings = 2
  const frozen = snapshotSpec(p)
  assert.equal(frozen.requirements.customVaryings, 2)
  assert(Object.isFrozen(frozen.dependencies))
  p.dependencies.reverse()
  assert.deepEqual(frozen.dependencies, ['Fire', 'Foam', 'Mask'])
  reject(p, 'dependencies/1', false)
  reject({ ...p, dependencies: ['Fire', 'Fire'] }, 'dependencies')
  reject({ ...p, dependencies: [] }, 'dependencies')
  reject({ ...p, dependencies: ['constructor'] }, 'dependencies/0')
  for (const n of [-1, 0, 0.5])
    reject(
      { ...frozen, requirements: { ...frozen.requirements, customVaryings: n } },
      'requirements/customVaryings',
    )
})
test('the editor exposes only inputs a projected host can supply and distinguishes pool trails from particles', () => {
  const spec = descriptor('screen')
  spec.requirements.semantics.push('worldNormal')
  spec.requirements.sceneDepth = true
  assert(
    materialCompatibility(spec, {
      domain: 'screen',
      output: 'mesh',
      sceneDepth: true,
      attributes: ['position'],
    }).ok,
  )
  const domainIssue = e => e.issues.some(i => i.path[0] === 'domain')
  assert.throws(() => bindingsFor(spec), domainIssue)
  assert.throws(() => bindingsFor(spec, { domain: 'decal' }), domainIssue)
  assert.throws(() => bindingsFor(spec, { domain: 'screen', output: 'pool', poolGeometry: 'mesh' }))
  assert.throws(() => bindingsFor(spec, { domain: 'screen', params: {} }))
  const form = bindingsFor(spec, { domain: 'screen' })
  const check = ajv.compile(z.toJSONSchema(form, { io: 'input' }))
  for (const value of [
    0,
    1,
    -1,
    1.1,
    { particle: 'phase' },
    {
      curve: [
        [0, 0],
        [1, 1],
      ],
    },
    { param: 'glow' },
  ]) {
    const ok = value === 0 || value === 1
    assert.equal(check({ amount: value }), ok)
    assert.equal(form.safeParse({ amount: value }).success, ok)
  }
  const strip = descriptor('surface')
  strip.requirements = { outputs: ['trail'], semantics: ['stripUV'], attributes: ['position', 'uv'] }
  const trail = bindingsFor(strip, { output: 'pool', poolGeometry: 'trail' })
  assert(trail.safeParse({ amount: { particle: 'phase' } }).success)
  assert(!trail.safeParse({ amount: { particle: 'age' } }).success)
  assert(!trail.safeParse({ amount: { curve: [[0, 1]], sample: 'stepStart' } }).success)
})
