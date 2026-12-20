import test from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { SphereGeometry } from 'three/webgpu'
import {
  catalog,
  createMaterialProgram,
  inspectMaterialProgram,
  shockwaveProgram,
  scalarUnits as units,
} from '@threert/materials'
import {
  blendStates,
  compileEffect,
  compileLibrary,
  scalarUnits,
  withMaterialSpecs,
  snapshotSpec,
  VfxPlayer,
} from '../../src/index.ts'
import {
  createProgramResources,
  withMaterialPrograms,
  createRenderer,
  createMaterialPool,
  VfxRuntime,
} from '../../src/webgpu/index.ts'
import { definition } from '../bindings/fixture.ts'
import { prepareLibrary } from '../../../../examples/foundry/host.ts'

const doc = JSON.parse(
  readFileSync(new URL('../../../../examples/foundry/foundry.library.json', import.meta.url)),
)
const empty = { materials: new Map(), meshes: new Set() }
const { programs: base } = prepareLibrary(doc)
const main = withMaterialSpecs(
  empty,
  base.map(p => p.spec),
)

test('Foundry keeps native plasma and explicitly blends the solid lava family for particles', () => {
  const { plasma, basalt } = doc.materials
  const native = inspectMaterialProgram(basalt.source).spec
  assert.equal(native.render.blend, 'opaque')
  assert.deepEqual(base[0].spec, inspectMaterialProgram(plasma.source, { id: 'plasma' }).spec)
  assert.deepEqual(
    base[1].spec,
    inspectMaterialProgram(basalt.source, { id: 'basalt', render: basalt.render }).spec,
  )
  assert.equal(base[1].spec.variant, native.variant)
  for (const {
    spec: { render },
  } of base) {
    assert.deepEqual(render.blend, blendStates.straight)
    assert.equal(render.coverage, 'alpha')
    assert.equal(render.queue, 3000)
    assert.equal(render.depthTest, 'less-equal')
    assert.equal(render.depthWrite, false)
  }
})

test('every writable port accepts its resolved default, including every scene feature', () => {
  assert.deepEqual(units, scalarUnits)
  let count = 0
  const programs = catalog.map(({ id, render }) => {
    const source = { type: id, inputs: {} }
    const native = createMaterialProgram(source)
    assert.deepEqual(inspectMaterialProgram(source).spec, native.spec)
    assert.deepEqual(native.spec.render.blend, render.blend)
    const options = { render: { blend: blendStates.straight } }
    const p = createMaterialProgram(source, options)
    assert.deepEqual(inspectMaterialProgram(source, options).spec, p.spec)
    assert.deepEqual(p.spec.render.blend, blendStates.straight)
    assert.equal(p.spec.variant, native.spec.variant)
    return p
  })
  for (const p of [...programs, shockwaveProgram()]) {
    const { spec } = p
    const table = withMaterialSpecs(empty, [spec])
    const bindings = Object.fromEntries(spec.ports.map(k => [k, spec.parameters[k].default]))
    const d = definition(1, { material: spec.id, shape: { kind: 'sprite' }, bindings })
    const program = compileEffect(d, table)
    assert(Object.isFrozen(program.materialPlan.specs[spec.id].parameters))
    assert.equal(program.materialPlan.bindings.length, spec.ports.length)
    assert(program.materialPlan.bindings.every(b => b.source === 'constant'))
    assert.deepEqual(program.materialPlan.specs[spec.id], spec)
    for (const k of spec.ports) {
      const q = structuredClone(d)
      q.layers.unit.settings.output.bindings[k] = spec.parameters[k].type === 'float' ? [1, 0, 0] : 1
      assert.throws(() => compileEffect(q, table), { pointer: '/layers/unit/settings/output/bindings/' + k })
      count++
    }
  }
  assert.equal(count, 41) // 34 catalog ports and 7 scene controls
})
test('schema, runtime, material library and core keep their dependency boundaries', async () => {
  for (const [file, forbidden] of [
    ['../../src/index.ts', /node_modules|\/webgpu\/|packages\/(?:materials|authoring)\//],
    ['../../src/webgpu/index.ts', /zod\/|packages\/(?:materials|authoring)\//],
    ['@threert/materials', /zod\/|packages\/(?:vfx|authoring)\//],
    ['@threert/materials/catalog', /node_modules|packages\/(?:vfx|authoring)\//],
  ]) {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(import.meta.resolve(file))],
      format: 'esm',
      target: 'es2023',
      platform: 'browser',
      bundle: true,
      metafile: true,
      write: false,
    })
    for (const path of Object.keys(metafile.inputs))
      assert.doesNotMatch(path.replaceAll('\\', '/'), forbidden)
  }
})
test('registry snapshot and ownership are independent of caller arrays, programs and geometry', () => {
  const geometry = new SphereGeometry(0.25)
  let retired = 0
  geometry.addEventListener('dispose', () => retired++)
  const incoming = { ...base[0], spec: structuredClone(base[0].spec) }
  const root = createProgramResources([incoming], new Map([['ball', geometry]]))
  const view = withMaterialPrograms(root, [base[1]])
  incoming.spec.parameters.gain.default = 2
  assert.equal(root.programs.get('plasma').spec.parameters.gain.default, 0.7)
  assert.equal(root.programs.size, 1)
  assert.equal(view.programs.size, 2)
  assert.throws(() => withMaterialPrograms(view, [base[1]]), /duplicate/)
  assert.throws(() => createProgramResources([base[0], base[0]]), /duplicate/)
  assert.throws(() => createProgramResources([{ spec: base[0].spec }]), /factory/)
  view.dispose()
  assert(!root.disposed && view.disposed)
  assert.equal(view.programs.size, 0)
  root.dispose()
  root.dispose()
  assert.equal(retired, 0)
  geometry.dispose()
  assert.equal(retired, 1)
  assert.throws(() => withMaterialPrograms(root, []), /live assets/)
})
test('mismatched variants or defaults, missing scene samplers and unknown static inputs fail before rendering', () => {
  const wave = shockwaveProgram()
  const registry = createProgramResources([...base, wave])
  const absent = compileEffect(
    definition(1, { shape: { kind: 'sprite' }, material: wave.spec.id }),
    registry.resources,
  )
  const enable = compileEffect(doc.effects[0], registry.resources)
  const changed = createMaterialProgram({ type: 'EnergyMaterial@1', inputs: { gain: 1.2 } }, { id: 'plasma' })
  assert.equal(changed.spec.variant, base[0].spec.variant)
  const flat = shockwaveProgram({ refraction: false, softParticles: false, displacement: false })
  assert.notEqual(flat.spec.variant, wave.spec.variant)
  const other = createProgramResources([changed, flat])
  try {
    assert.throws(() => createRenderer(registry, [absent]), /sceneColor/)
    assert.throws(() => createRenderer(other, [absent]), /incompatible program/)
    assert.throws(() => createRenderer(other, [enable]), /incompatible program/)
    const d = structuredClone(doc.effects[0])
    d.layers.cores.settings.output.bindings.tint = [1, 0, 0]
    assert.doesNotThrow(() => compileEffect(d, main))
    d.layers.cores.settings.output.bindings.seed = 42
    assert.throws(() => compileEffect(d, main), { pointer: '/layers/cores/settings/output/bindings/seed' })
  } finally {
    registry.dispose()
    other.dispose()
  }
})
test('field.at samples both sites independently and fixed exposure is invariant to frame partitioning', () => {
  const programs = compileLibrary(doc.effects, main)
  const effect = programs.get('HeatedPair')
  const fields = [{ field: 'furnace', id: 'spot', position: [-0.75, 0, 0], value: 1, radius: 0.45 }]
  const run = steps => {
    const player = new VfxPlayer()
    try {
      const left = player.play(effect, { data: { fields } }),
        right = player.play(effect, { data: { fields: [] } })
      for (let i = 0; i < steps; i++) player.update(0.5 / steps)
      const sample = h => [0, 1].map(i => h.frame.data.particle(h.frame.bursts[0], i).materials.main.gain)
      left.setParameter('falloff', 3)
      player.update(0)
      assert.equal(left.frame.parameters.falloff, 3)
      assert.equal(right.frame.parameters.falloff, 1.2)
      assert.equal(Object.isFrozen(left.frame.parameters), true)
      assert.deepEqual(sample(right), [0, 0])
      assert.throws(() => left.setParameter('falloff', 10), /range/)
      return sample(left)
    } finally {
      player.dispose()
    }
  }
  const one = run(1)
  assert(Math.abs(one[0] - 1) < 1e-6 && one[1] === 0)
  for (const steps of [15, 30, 72]) assert.deepEqual(run(steps), one)
})
test('invalid units, shapes, ranges, reserved names and duplicate ports return source pointers', () => {
  const f = base[0].spec
  for (const [edit, pointer] of [
    [s => s.ports.push('gain'), '/ports'],
    [s => (s.parameters.gain.animatable = false), '/parameters/gain/animatable'],
    [s => (s.parameters.gain.default = 5), '/parameters/gain/default'],
    [s => (s.parameters.gain.unit = ''), '/parameters/gain/unit'],
    [s => (s.parameters.gain.max = -1), '/parameters/gain/max'],
    [s => (s.parameters.gain.stage = 'compute'), '/parameters/gain/stage'],
    [s => (s.parameters.constructor = { ...s.parameters.gain }), '/parameters/constructor'],
    [s => (s.render.queue = 9000), '/render/queue'],
    [s => (s.render.displacement = -1), '/render/displacement'],
  ]) {
    const spec = structuredClone(f)
    edit(spec)
    assert.throws(() => snapshotSpec(spec), { pointer: '/material' + pointer })
  }
  for (const [key, binding, suffix] of [
    ['gain', { param: 'falloff' }, '/param'],
    ['gain', { particle: 'velocity' }, ''],
    ['rimPower', { particle: 'phase' }, ''],
    ['rimPower', { curve: [[0, 0.1]] }, '/curve/0/1'],
    ['gain', { curve: [[0, 0.3]], sample: 'wrong' }, '/sample'],
    ['gain', { param: 'falloff', field: 'furnace' }, '/field'],
  ]) {
    const input = structuredClone(doc.effects[0])
    input.layers.cores.settings.output.bindings[key] = binding
    assert.throws(() => compileEffect(input, main), {
      pointer: '/layers/cores/settings/output/bindings/' + key + suffix,
    })
  }
})
test('pool configuration errors are diagnosed before probing the device', async () => {
  const args = { capacity: 7, program: base[0] }
  for (const [input, pointer] of [
    [null, '/pool'],
    [{ ...args, material: 42 }, '/pool/material'],
    [{ ...args, materialInputs: {} }, '/pool/materialInputs'],
    [{ ...args, parameters: null }, '/parameters'],
    [{ ...args, parameters: { fast: 1 } }, '/parameters/fast'],
    [{ ...args, bindings: { gain: { param: 'missing' } } }, '/pool/bindings/gain/param'],
  ])
    await assert.rejects(createMaterialPool(null, input), { pointer })
})
test('asset-free runtime resolves missing programs at the referencing output', async () => {
  const runtime = new VfxRuntime(null)
  try {
    await assert.rejects(runtime.replace(doc.effects, {}), e =>
      e.pointer.endsWith('/settings/output/material'),
    )
    assert.equal(runtime.generation, 0)
    assert.equal(runtime.loading, false)
  } finally {
    await runtime.dispose()
  }
})
