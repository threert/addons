import test from 'node:test'
import assert from 'node:assert/strict'
import { attribute, float, varying, vec2, vec3, vec4 } from 'three/tsl'
import { MaterialProgramCache } from '@threert/materials/programs'
import { validateContext } from '@threert/materials/programs'
import { program } from './fixture.ts'

test('material leases capture each stream getter once and include varying and stream identities in the key', t => {
  const cache = new MaterialProgramCache()
  const shader = program()
  const streams = Object.fromEntries(
    shader.spec.requirements.streams
      .filter(s => s.stage !== 'vertex')
      .map(s => [s.attribute, attribute(s.attribute, s.type)]),
  )
  const context = {
    time: float(0),
    uv: vec2(0),
    tint: vec4(1),
    position: vec3(0),
    normal: vec3(0, 0, 1),
    view: vec3(0, 0, 1),
    depth: float(1),
    inputs: { inst: attribute('inst', 'vec4') },
    streams,
    varyings: { basis: varying(vec3(1)) },
  }
  let reads = 0
  const first = cache.acquire(shader, {
    ...context,
    streams: {
      ...streams,
      get color() {
        reads++
        return streams.color
      },
    },
  })
  assert.equal(reads, 1)
  const same = cache.acquire(shader, context)
  const other = cache.acquire(shader, {
    ...context,
    streams: { ...streams, color: attribute('independent', 'vec4') },
  })
  const axes = cache.acquire(shader, { ...context, varyings: { basis: varying(vec3(0.5)) } })
  t.after(() => {
    for (const lease of [first, same, other, axes]) lease.release()
    assert.equal(cache.stats.entries, 0)
    cache.dispose()
  })
  assert.equal(first.material, same.material)
  assert.equal(new Set([first.material, other.material, axes.material]).size, 3)
  assert.equal(cache.stats.hits, 1)
  for (const color of [null, undefined, attribute('tint', 'vec3')]) {
    assert.throws(() => cache.acquire(shader, { ...context, streams: { ...streams, color } }), {
      code: 'INVALID_NODE',
      path: '/context/streams/color',
    })
  }
  assert.equal(cache.stats.misses, 3)
  validateContext(shader.spec, context)
  assert.throws(
    () => validateContext(shader.spec, { ...context, inputs: { inst: attribute('bad', 'vec3') } }),
    { code: 'INVALID_NODE', path: '/inputs/inst' },
  )
})
