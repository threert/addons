import assert from 'node:assert/strict'
import test from 'node:test'
import { link } from '@threert/authoring/link'
import { planStateless } from '../../src/index.ts'
import { createStatelessEffect } from '@threert/vfx/webgpu/runtime'
import { definitions } from './cases.mjs'

const { impacts, ward, fog, plans } = definitions()
test('the glass and crossed vapour use ordinary authored bursts with no persistent particles', () => {
  const costs = plans.map(plan => {
    assert.deepEqual(plan.reasons, [])
    assert.equal(plan.cost.bytesPerParticle, 0)
    return [plan.cost.draws, plan.cost.bursts, plan.cost.particles, plan.cost.bytes]
  })
  assert.deepEqual(costs, [
    [1, 1, 1, 208],
    [2, 24, 216, 2688],
  ])
  const effect = link(fog).effects.get('Vapour')
  const constrained = planStateless(effect, { maxPlays: 12, maxBytes: 2687 })
  assert(!constrained.ok)
  assert.equal(constrained.reasons[0].pointer, '/stateless/maxBytes')
})
test('contact payloads and drag stay on the scheduled player', () => {
  const playing = link(impacts).effects
  for (const name of ['ImpactSteel', 'ImpactStep']) {
    const plan = planStateless(playing.get(name))
    assert(!plan.ok)
    assert(plan.reasons.some(x => x.code === 'signal' && x.pointer.startsWith('/timeline/')))
    assert(plan.reasons.some(x => x.code === 'attachment'))
  }
})
test('invalid device profiles, duplicate ids and aborted loads fail before touching the renderer', async () => {
  const renderer = {
    get initialized() {
      throw Error('Unexpected renderer access')
    },
  }
  const reason = new Error('Cancelled load')
  const source = ward.effects[0]
  await assert.rejects(
    createStatelessEffect(renderer, source, { signal: AbortSignal.abort(reason) }),
    error => error === reason,
  )
  for (const variantProfile of [
    { entries: ['Ward', 'Ward'] },
    { tiers: [{ id: 'Low', materialBudget: { each: { lobes: -1 } } }] },
  ])
    await assert.rejects(createStatelessEffect(renderer, source, { variantProfile }), e =>
      e.pointer?.startsWith('/variantProfile/'),
    )
  await assert.rejects(createStatelessEffect(renderer, source, { variantBudget: { materials: -1 } }), {
    pointer: '/variantBudget/materials',
  })
})
