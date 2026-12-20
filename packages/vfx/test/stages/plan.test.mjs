import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compileEffect,
  createSimulation,
  EffectError,
  planExecution,
  planSimulationStages,
} from '../../src/index.ts'
import { definition, emit, resources } from '../simulation/fixture.mjs'
import { stages } from './fixture.ts'
import { effectSchema, simulationStages } from '@threert/authoring'

const pointer = path => e => e instanceof EffectError && e.pointer === path
const base = '/layers/spark/simulation/stages'
const plan = doc =>
  compileEffect(definition(emit({ stages: doc })), resources).simulation.layers.spark.stagePlan

test('CPU-only playback cannot silently skip registered GPU kernels', () => {
  const program = compileEffect(definition(emit({ stages })), resources)
  assert.throws(() => createSimulation(program), pointer(base))
  assert.throws(() => planExecution(program), pointer(base))
})

test('the device reservation includes all stage storage and clocks per concurrent play', () => {
  const plain = compileEffect(definition(emit()), resources)
  const program = compileEffect(definition(emit({ stages })), resources)
  // Isolate storage for the stage sequence from the vertex-only alternative.
  const options = { maxPlays: 3, pool: { mode: 'auto', stateless: false }, capabilities: { compute: true } }
  assert.equal(planExecution(plain, { ...options, pool: { mode: 'auto' } }).spark.pool.path, 'stateless')
  const standard = planExecution(plain, options).spark.pool
  const active = planExecution(program, options).spark.pool
  const stage = program.simulation.layers.spark.stagePlan
  assert.equal(active.path, 'pool')
  assert.equal(active.storageBytes - standard.storageBytes, 3 * (stage.storageBytes + stage.overheadBytes))
  assert.equal(active.uploadBytes - standard.uploadBytes, 3 * stage.uploadBytes)
  for (const change of [
    { pool: { mode: 'auto', maxBytes: active.storageBytes - 1 } },
    { mode: 'cpu' },
    { capabilities: { compute: true, maxStorageBufferBindingSize: 512 } },
  ]) {
    assert.throws(() => planExecution(program, { ...options, ...change }), pointer(base))
  }
})

test('authored stages compile immutable rank, binding, storage and dispatch plans', () => {
  const source = structuredClone(stages)
  assert.deepEqual(
    effectSchema.parse(definition(emit({ stages: source }))).layers.spark.simulation.stages,
    source,
  )
  const p = plan(source)
  assert.deepEqual(p, planSimulationStages(JSON.parse(JSON.stringify(stages)), base))
  assert.equal(p.storageBytes, 4 * (189 + 2 * (63 + 9 + 63)))
  assert.equal(p.overheadBytes, 592)
  assert.equal(p.uploadBytes, 16)
  assert.equal(p.dispatches, 9)
  assert.deepEqual(
    p.sequence.map(x => x.pingPong),
    [[], [], ['plane'], ['memory'], ['pressure'], []],
  )
  assert.deepEqual(
    p.sequence.map(x => x.storageBindings),
    [4, 3, 3, 4, 5, 4],
  )
  assert.deepEqual(p.sequence[4].signature, {
    iterate: 'grid2d',
    reads: ['grid2d:f32', 'grid2d:u32', 'buffer:i32'],
    writes: ['grid2d:f32'],
  })
  assert.equal(p.sequence[0].pointer, base + '/sequence/0')
  assert.deepEqual(p.resources.density.size, [9, 7, 3])
  assert.deepEqual(p.resources.memory.size, [9, 1, 1])
  assert.deepEqual(p.resources.pressure.size, [9, 7, 1])
  source.sequence[0].writes[0] = 'plane'
  source.resources.density.size[0] = 8
  assert.equal(p.sequence[0].writes[0], 'density')
  assert.equal(p.resources.density.size[0], 9)
  assert.throws(() => p.sequence[2].pingPong.push('particles'), TypeError)
  assert(Object.isFrozen(p.resources.plane.size) && Object.isFrozen(p.hazards[0]))
})

test('read and write hazards preserve author order and keep all outstanding readers', () => {
  const resources = {
    a: { kind: 'buffer', format: 'i32', length: 3 },
    b: { kind: 'buffer', format: 'u32', length: 3 },
  }
  const stage = (id, reads, writes) => ({ id, kernel: id, iterate: 'a', reads, writes })
  const p = planSimulationStages({
    resources,
    sequence: [
      stage('start', [], ['a']),
      stage('one', ['a'], ['b']),
      stage('two', ['a'], ['b']),
      stage('finish', ['a'], ['a']),
    ],
  })
  assert.deepEqual(
    p.hazards.map(({ resource, kind, from, to }) => [resource, kind, from, to]),
    [
      ['a', 'RAW', 'start', 'one'],
      ['a', 'RAW', 'start', 'two'],
      ['b', 'WAW', 'one', 'two'],
      ['a', 'RAW', 'start', 'finish'],
      ['a', 'WAW', 'start', 'finish'],
      ['a', 'WAR', 'one', 'finish'],
      ['a', 'WAR', 'two', 'finish'],
    ],
  )
  assert.deepEqual(
    p.sequence.map(x => x.id),
    ['start', 'one', 'two', 'finish'],
  )
  const pure = planSimulationStages({
    resources: {},
    sequence: [
      { id: 'motion', kernel: 'move', iterate: 'particles', reads: ['particles'], writes: ['particles'] },
    ],
  })
  assert.equal(pure.storageBytes, 0)
  assert.equal(pure.sequence[0].storageBindings, 3)
})

test('source pointers reject invalid domains, data, aliases and ambiguous ordering', () => {
  for (const [mutate, path] of [
    [s => (s.wgsl = 'do not inject'), '/wgsl'],
    [s => (s.sequence[0].body = 'raw statements'), '/sequence/0/body'],
    [s => (s.resources['bad/~'] = s.resources.density), '/resources/bad~1~0'],
    [s => (s.resources.particles = s.resources.plane), '/resources/particles'],
    [s => (s.resources.extra = s.resources.plane), '/resources/extra'],
    [s => (s.resources.memory.size = [2, 2]), '/resources/memory/size'],
    [s => (s.resources.memory.length = 0), '/resources/memory/length'],
    [s => (s.resources.plane.size = [9]), '/resources/plane/size'],
    [s => (s.resources.plane.size = [-2, 3]), '/resources/plane/size/0'],
    [s => (s.resources.density.size = [4096, 4096, 2]), '/resources/density/size'],
    [s => (s.resources.pressure.format = 'number'), '/resources/pressure/format'],
    [s => (s.resources.plane.kind = 'texture'), '/resources/plane/kind'],
    [s => (s.sequence = []), '/sequence'],
    [s => (s.sequence[1].id = 'bin'), '/sequence/1/id'],
    [s => (s.sequence[0].kernel = 'constructor'), '/sequence/0/kernel'],
    [s => (s.sequence[0].kernel = 'x();'), '/sequence/0/kernel'],
    [s => (s.sequence[2].kernel = 'histogram'), '/sequence/2/kernel'],
    [s => (s.sequence[0].iterations = null), '/sequence/0/iterations'],
    [s => (s.sequence[2].iterations = 65), '/sequence/2/iterations'],
    [s => (s.sequence[1].iterate = 'memory'), '/sequence/1/iterate'],
    [s => s.sequence[1].reads.push('none'), '/sequence/1/reads/1'],
    [s => s.sequence[1].reads.push('pressure'), '/sequence/1/reads/1'],
    [s => s.sequence[1].reads.push('density'), '/sequence/1/reads/1'],
    [s => (s.sequence[0].writes = []), '/sequence/0/writes'],
    [s => s.sequence[1].writes.push('particles'), '/sequence/1/writes/1'],
    [s => (s.sequence[0].clear = ['plane']), '/sequence/0/clear/0'],
    [s => (s.sequence[5].clear = ['particles']), '/sequence/5/clear/0'],
    [s => (s.sequence[5].reads = ['pressure']), '/sequence/5/reads'],
    [s => s.sequence.forEach(x => (x.iterations = 64)), '/sequence/4/iterations'],
  ]) {
    const doc = structuredClone(stages)
    mutate(doc)
    assert.equal(simulationStages.safeParse(doc).success, false, path)
    assert.throws(() => plan(doc), pointer(base + path), path)
    assert.throws(() => planSimulationStages(doc), pointer('/stages' + path), path)
  }
  assert.throws(() => plan(null), pointer(base))
  assert.throws(
    () => planSimulationStages({ ...stages, sequence: [undefined] }),
    pointer('/stages/sequence/0'),
  )
})

test('storage budgets include both banks and every implicit counter', () => {
  const names = ['a', 'b', 'c', 'd']
  const resources = Object.fromEntries(
    names.map(key => [key, { kind: 'buffer', length: 1 << 24, format: 'f32' }]),
  )
  const sequence = names.map(id => ({ id, kernel: id, iterate: id, reads: [id], writes: [id] }))
  assert.throws(() => planSimulationStages({ resources, sequence }), pointer('/stages/resources/c'))
  assert.equal(simulationStages.safeParse({ resources, sequence }).success, false)
  const all = { id: 'full', kernel: 'tooMany', iterate: 'a', reads: names, writes: names }
  assert.throws(() => planSimulationStages({ resources, sequence: [all] }), pointer('/stages/sequence/0'))
  resources.c.length = resources.d.length = 16
  const limited = planSimulationStages({
    resources: { a: resources.a, b: resources.b },
    sequence: sequence.slice(0, 2),
  })
  assert.equal(limited.storageBytes, 256 * 1024 ** 2)
})
