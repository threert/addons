import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { link } from '@threert/authoring/link'
import { compileLibrary, planLibraryExecution, planStateless, snapshotSpec } from '../../src/index.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { flockInk } from '../fixtures/samples/flock/material.ts'
import { groups } from '../project-library/cases.mjs'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'

const policy = { mode: 'auto', maxActivations: 1, eventCapacity: 4096 }
const options = { pool: policy, maxPlays: 1, capabilities: { webgpu: true, compute: true } }
const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8').replace(/^\uFEFF/, ''))

function originals({ id, docs, libs }) {
  const materials = new Map(),
    meshes = new Set()
  for (const { materials: definitions, meshes: geometry } of libs) {
    for (const key of Object.keys(geometry)) meshes.add(key)
    for (const [key, item] of Object.entries(definitions)) {
      const path = '/materials/' + key
      materials.set(key, snapshotSpec(materialSpec(item, path), path))
    }
  }
  if (id === 'main') materials.set('FlockInk', snapshotSpec(flockInk.spec))
  return [...compileLibrary(docs, { materials, meshes }).values()]
}

function inspect(programs, settings) {
  const { pools } = planLibraryExecution(programs, settings)
  const baseline = planLibraryExecution(programs, {
    ...settings,
    pool: { ...settings.pool, stateless: false },
  })
  assert(reservedPoolBytes(pools) <= reservedPoolBytes(baseline.pools))
  const counts = { pool: 0, stateless: 0, standard: 0 },
    chosen = {}
  let tables = 0,
    resident = 0
  for (const [program, decisions] of pools) {
    const keys = []
    for (const [key, item] of Object.entries(decisions)) {
      counts[item.path]++
      assert.equal(item.slots, baseline.pools.get(program)[key].slots)
      if (item.path === 'stateless') {
        keys.push(key)
        const cost = item.stateless.reduce((sum, g) => sum + g.bursts * g.stride * 16, 0) * item.slots
        assert.equal(cost, item.storageBytes)
        assert.equal(item.recordBytes, 0)
        tables += cost
      } else {
        assert.equal(item.path, 'pool')
        assert.ok(item.statelessIssue?.pointer)
        resident += item.storageBytes
      }
    }
    const manual = planStateless(program)
    assert.deepEqual(
      keys,
      manual.partition?.stateless ?? [],
      'planner and scheduler diverged for ' + program.definition.id,
    )
    if (keys.length) chosen[program.definition.id] = keys.length
  }
  assert.equal(reservedPoolBytes(pools), resident + tables)
  return { chosen, counts }
}

test('original libraries keep all 200 emitters including independent children of moving or event-triggered parents', () => {
  const sets = groups(),
    before = JSON.stringify(sets.map(g => g.docs))
  const selected = {}
  let native = 0,
    stateless = 0,
    docs = 0
  for (const group of sets) {
    const programs = originals(group)
    const settings = {
      ...options,
      ...(group.id === 'main' && { depthSurfaces: ['wall'], gpuSurfaces: { floor: 'plane' } }),
    }
    const { chosen, counts } = inspect(programs, settings)
    Object.assign(selected, chosen)
    native += counts.pool
    stateless += counts.stateless
    docs += programs.length
  }
  assert.deepEqual({ docs, native, stateless }, { docs: 27, native: 129, stateless: 71 })
  assert.deepEqual(selected, {
    FX_Qigong_ChargeCore_Excerpt: 3,
    FX_Qigong_ChargeCore: 9,
    FX_Qigong_Muzzle: 5,
    gateFold: 7,
    gateOrrery: 33,
    FX_Starblade_GroundArc: 4,
    FX_Starblade_Slash: 5,
    StormLoom_Bloom: 5,
  })
  assert.equal(JSON.stringify(sets.map(g => g.docs)), before)
})

test('the four original workshop libraries select 41 analytic emitters and keep 19 simulated ones', () => {
  const meshes = new Set(Object.keys(json('../fixtures/samples/resources.json').meshes))
  const expected = { crescent: [9, 12], core: [14, 4], rune: [12, 2], rift: [6, 1] }
  for (const [name, [stateless, pool]] of Object.entries(expected)) {
    const source = json('../workshop/' + name + '/Skill.library.json')
    const { effects } = link(source, { meshes, materials: new Map() })
    const { counts } = inspect([...effects.values()], options)
    assert.deepEqual(counts, { pool, stateless, standard: 0 }, name)
  }
})

test('at 31 logical pipelines only the four cost-neutral substitutions survive in either root order', () => {
  const programs = originals(groups().find(g => g.id === 'main'))
  const settings = {
    ...options,
    depthSurfaces: ['wall'],
    gpuSurfaces: { floor: 'plane' },
    variantBudget: { pipelines: 31 },
  }
  for (const roots of [programs, programs.toReversed()]) {
    const { pools } = planLibraryExecution(roots, settings)
    const selected = [],
      reverted = []
    for (const [program, rows] of pools)
      for (const [key, item] of Object.entries(rows)) {
        const layer = program.definition.id + '/' + key
        if (item.path === 'stateless') selected.push(layer)
        else {
          assert.equal(item.path, 'pool')
          if (item.statelessIssue?.pointer === '/variantBudget/pipelines') reverted.push(layer)
        }
      }
    assert.deepEqual(selected.sort(), [
      'FX_Qigong_ChargeCore/Shell',
      'FX_Qigong_Muzzle/BackGust',
      'FX_Starblade_GroundArc/Cracks',
      'FX_Starblade_Slash/CutsDark',
    ])
    assert.equal(reverted.length, 67)
    assert.equal(reservedPoolBytes(pools), 102332000)
  }
})
