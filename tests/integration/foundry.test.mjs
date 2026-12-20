import assert from 'node:assert/strict'
import test from 'node:test'
import { librarySchema } from '@threert/authoring'
import { link } from '@threert/authoring/link'
import { createProgramResources } from '@threert/vfx/webgpu'
import { compileLibrary } from '@threert/vfx'
import library from '../../examples/foundry/foundry.library.json' with { type: 'json' }
import { prepareLibrary } from '../../examples/foundry/host.ts'
import { runFoundry } from '../../examples/foundry/run.mjs'

test('the runtime accepts both linked materials with matching ports and render states', () => {
  const { document, plans, effects } = link(library)
  const { programs } = prepareLibrary(document)
  const registry = createProgramResources(programs)
  try {
    const compiled = compileLibrary(document.effects, registry.resources)
    assert.deepEqual([...compiled.keys()], ['HeatedPair', 'CoolingStone'])
    assert.equal(programs.length, 2)
    for (const { spec } of programs) {
      assert.deepEqual(spec, plans.get(spec.id).spec)
    }
    for (const [id, program] of compiled) {
      assert.deepEqual(program.materialPlan.bindings, effects.get(id).materialPlan.bindings)
    }
  } finally {
    registry.dispose()
  }
})

test('moving the heat source activates the second particle and preserves the first', () => {
  const frames = runFoundry()
  const actual = frames.map(frame => frame.map(gain => Math.round(gain * 1e6) / 1e6))
  assert.deepEqual(actual, [
    [1, 0],
    [1, 1],
  ])
})

test('a well-formed effect with a missing material reports its document location', () => {
  const source = structuredClone(library)
  source.effects[0].layers.cores.settings.output.material = 'missing'
  assert.ok(librarySchema.safeParse(source).success)
  assert.throws(() => link(source), {
    pointer: '/effects/0/layers/cores/settings/output/material',
  })
})
