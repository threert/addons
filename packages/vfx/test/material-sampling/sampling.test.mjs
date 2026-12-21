import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as T from 'three/webgpu'
import { vec2, vec3, float } from 'three/tsl'
import { materialCompositionSchema } from '@threert/authoring'
import { materialProgramSchema } from '@threert/authoring'
import { MaterialTextures } from '@threert/materials'
import { createCompositionProgram, createCompositionMeshMaterial } from '@threert/materials/programs'
import { inspectCompositionProgram as inspect } from '@threert/materials/authoring'
import { snapshotSpec } from '../../src/index.ts'
const read = () =>
  JSON.parse(readFileSync(new URL('Relief.library.json', import.meta.url), 'utf8')).materials.Relief.source
test('explicit mip sampling is shared by both stages and has no implicit derivatives', () => {
  const source = read(),
    plan = inspect(source)
  assert.deepEqual(materialCompositionSchema.parse(source), source)
  assert.deepEqual(materialProgramSchema.parse(plan.spec), snapshotSpec(plan.spec))
  assert.equal(plan.spec.parameters.mip.stage, 'both')
  assert.equal(plan.spec.requirements.usesFragmentDerivatives, false)
  assert.deepEqual(plan.vertexInstructions[0], plan.instructions[0])
  assert.equal(plan.vertexInstructions[0].level.value.param, 'mip')
  const alt = read()
  alt.textures.height.resource = 'Replacement'
  assert.equal(inspect(alt).spec.variant, plan.spec.variant)
  alt.nodes.read.level = 0.5
  delete alt.parameters
  assert.notEqual(inspect(alt).spec.variant, plan.spec.variant)
})
test('vertex sampling requires an explicit nonnegative scalar level and matching slot', () => {
  for (const [path, change] of [
    ['/nodes/read/level', d => delete d.nodes.read.level],
    ['/nodes/read/level', d => (d.nodes.read.level = -1)],
    ['/nodes/read/level', d => (d.nodes.read.level = [0, 1])],
    ['/nodes/read/level/input', d => (d.nodes.read.level = { input: 'sceneDepth' })],
    ['/textures/height/stage', d => (d.textures.height.stage = 'fragment')],
    ['/textures/height/stage', d => (d.textures.height.stage = 'vertex')],
  ]) {
    const source = read()
    change(source)
    assert.throws(() => inspect(source), { path }, path)
    const result = materialCompositionSchema.safeParse(source)
    assert(!result.success, path)
    assert.equal('/' + result.error.issues[0].path.join('/'), path)
  }
})
test('vertex-only sampling and implicit fragment sampling can coexist', () => {
  const source = read()
  source.textures.height.stage = 'vertex'
  source.textures.paint = { ...source.textures.height, stage: 'fragment' }
  source.nodes.color = { sample: 'paint', uv: { input: 'uv' } }
  source.nodes.compare.components[1].node = 'color'
  const plan = inspect(source)
  assert.equal(plan.spec.parameters.mip.stage, 'vertex')
  assert(plan.spec.requirements.usesFragmentDerivatives)
  assert.deepEqual(
    plan.instructions.filter(i => i.sample).map(i => i.sample),
    ['paint'],
  )
  assert.deepEqual(
    plan.vertexInstructions.filter(i => i.sample).map(i => i.sample),
    ['height'],
  )
  assert.deepEqual(materialCompositionSchema.parse(source), source)
})
test('slot and node checks protect shared mip bindings without an unowned lease', () => {
  const map = new T.DataTexture(),
    table = new MaterialTextures({ ReliefMap: map })
  const sampler = table.vertexSampler(read().textures)
  assert.throws(() => sampler.sample('height', vec2(0)), { code: 'MISSING_LEVEL' })
  assert.throws(() => sampler.sample('height', vec2(0), vec3(1)), { path: '/textures/height/level' })
  assert.throws(() => sampler.sample('height', vec3(0), float(1)), { path: '/textures/height/uv' })
  const program = createCompositionProgram(read(), { id: 'Ripple' }, table)
  const geometry = new T.PlaneGeometry()
  assert.equal(table.stats.references, 0)
  const material = createCompositionMeshMaterial(program, geometry)
  assert.equal(table.stats.references, 1)
  material.dispose()
  assert.equal(table.stats.references, 0)
  table.dispose()
  assert.throws(() => sampler.sample('height', vec2(0), float(1)), { code: 'TEXTURES_DISPOSED' })
  geometry.dispose()
  map.dispose()
})
