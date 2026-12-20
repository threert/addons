import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { forcePose, poolPoseColumns, poolReads } from '../../src/execution/outputs.ts'
import { linkMaterialInputs } from '../../src/materials.ts'
import { outputsOf, outputPath } from '../../src/renderers/index.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { drawTransform, sortCenter } from '../../src/webgpu/lifecycle/pose.ts'
import { createMaterialPool } from '../../src/webgpu/pool-material.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { shader } from '../../src/webgpu/pool/shader.ts'
import { particle } from '../execution/fixture.ts'
import { effect, programs } from './fixture.ts'

const options = { maxPlays: 1, capabilities: { compute: true }, pool: { mode: 'required' } }
const materials = new Map(programs().map(({ spec }) => [spec.id, spec]))
const compile = d => compileEffect(d, { materials, meshes: new Set(['panel']) })
const at = pointer => error => error instanceof EffectError && error.pointer === pointer

test('the planner and the WGSL layout use the same shared input slots across four drawings', () => {
  const source = effect(7)
  const p = compile(source)
  const profile = p.layers.unit.settings
  const ports = Object.fromEntries(
    outputsOf(profile).map(([name, o]) => [
      name,
      linkMaterialInputs(
        materials.get(o.material),
        o.bindings,
        p.definition.params,
        outputPath('/pool', name),
      ).reads,
    ]),
  )
  const { inputs, aliases } = poolReads(ports)
  assert.equal(aliases.main.inst, 'inst')
  assert.equal(aliases.streak.inst, 'inst')
  assert.notEqual(aliases.fleck.inst, 'inst')
  assert.equal(aliases.echo.inst, undefined)
  assert.deepEqual(inputs.inst.components, [
    0,
    { particle: 'age' },
    { attribute: 'seed' },
    { particle: 'gain' },
  ])
  assert.deepEqual(inputs[aliases.fleck.inst].components, [
    0,
    { attribute: 'seed' },
    0.7,
    { particle: 'age' },
  ])
  const plan = planPool({
    capacity: 7,
    [authored]: profile,
    materialInputs: inputs,
    ...source.data.emitters.unit,
  })
  const gpu = planExecution(p, options).unit.pool
  assert.equal(gpu.capacity, 7)
  assert.equal(gpu.recordBytes, 288)
  assert.equal(gpu.recordBytes, plan.layout.stride)
  assert.equal(plan.sizes.particles, 7 * 288)
  assert.deepEqual(
    Object.values(plan.layout.inputs).map(x => [x.type, x.offset]),
    [
      ['vec4', 128],
      ['vec4', 144],
      ['vec3', 160],
    ],
  )
  assert.deepEqual(
    Object.values(gpu.outputs).map(x => [x.shape, x.indexed]),
    [
      ['mesh', true],
      ['sprite', false],
      ['stretched', false],
      ['mesh', true],
    ],
  )
  assert.equal(poolPoseColumns(profile), 4)
  assert.match(shader(plan), /p\.axisX=vec4f/)
  const pose = drawTransform(profile.outputs.echo)
  assert.match(pose, /let translation=offset;/)
  const center = sortCenter(profile, profile.outputs.echo)(plan.layout.stride / 16)
  assert.ok(center.includes(pose))
  assert.match(center, /let at=base\+11u;/)
})

test('simple sprites avoid pose storage until a sibling needs full axes or a different random tile grid', () => {
  const profile = particle()
  profile.output.atlas = { columns: 2, rows: 2, frame: 'random' }
  profile.outputs = { light: { shape: { kind: 'sprite' }, material: 'frost', scale: 0.8 } }
  const plan = () => planPool({ capacity: 3, [authored]: structuredClone(profile) })
  assert.equal(plan().layout.stride, 160)
  assert.doesNotMatch(shader(plan()), /poseKeys|axisX/)
  const bound = planPool({ capacity: 3, [authored]: structuredClone(profile), [forcePose]: true })
  assert.equal(bound.layout.stride, 224)
  assert.match(shader(bound), /p\.axisX=vec4f/)
  profile.outputs.light.atlas = { columns: 4, rows: 2, frame: 'random' }
  assert.equal(plan().layout.stride, 224)
  profile.outputs.light = { shape: { kind: 'sprite' }, material: 'frost', offset: [0.25, 0.2, 0] }
  assert.equal(plan().layout.stride, 224)
  delete profile.outputs
  profile.output.shape = { kind: 'stretched', length: 1, speed: 0.1 }
  assert.equal(plan().layout.stride, 224)
  assert.equal(planPool({ capacity: 3 }).layout.stride, 112)
})

test('shared column names resist collisions and uniform substitutions never alias different expressions', () => {
  const x = { type: 'float', read: { particle: 'age' } },
    y = { type: 'float', read: { particle: 'gain' } }
  const vec = (key, n) => ({
    type: 'vec4',
    components: [{ param: key }, { attribute: 'seed' }, n, { particle: 'age' }],
  })
  const { inputs, aliases } = poolReads({
    fleck: { gain: y, equal: vec('width', 0.7), other: vec('height', 0.5) },
    main: { gain: x, input1: x, color: vec('bright', 0.7) },
    echo: { shift: { type: 'vec4', components: [1, 2, { param: 'offset' }, 0] } },
  })
  assert.equal(aliases.main.gain, 'gain')
  assert.equal(aliases.main.input1, 'input1')
  assert.equal(aliases.fleck.equal, 'color')
  assert.equal(aliases.fleck.gain, 'input2')
  assert.notEqual(aliases.fleck.other, 'color')
  assert.equal(inputs.input2, y)
  assert.equal(Object.keys(inputs).length, 5)
  assert.deepEqual(Object.keys(aliases.echo), [])
  assert.equal(inputs.color.components[0], 0)
})

test('binding errors report output-local pointers before creating a device or accepting unresolved globals', async () => {
  const [mesh, ink] = programs(),
    { params } = effect()
  for (const [extra, path] of [
    [{ program: mesh }, '/pool/program'],
    [{ particleMotion: 1 }, '/pool/particleMotion'],
    [{ params: { g: { ...params.power, global: 'world' } } }, '/params/g/global'],
    [
      { bindings: { inst: { components: [1, { param: 'missing' }, 0, 0] } } },
      '/pool/bindings/inst/components/1/param',
    ],
    [
      { bindings: { inst: { components: [1, { attribute: 'missing' }, 0, 0] } } },
      '/pool/bindings/inst/components/1/attribute',
    ],
    [{ parameters: { wash: [-1, 0, 0] } }, '/parameters/wash/0'],
    [{ parameters: { drift: [1, -2.125, 0] } }, '/parameters/drift/1'],
    [{ bindings: { color: { attribute: 'missing' } } }, '/pool/bindings/color/attribute'],
  ])
    await assert.rejects(
      createMaterialPool(undefined, { program: ink, capacity: 1, params, ...extra }),
      at(path),
    )
  const source = effect()
  source.layers.unit.settings.outputs.fleck.bindings.inst.components[1] = { attribute: 'missing' }
  assert.throws(
    () => compile(source),
    at('/layers/unit/settings/outputs/fleck/bindings/inst/components/1/attribute'),
  )
})
