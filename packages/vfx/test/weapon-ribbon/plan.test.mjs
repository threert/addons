import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, compileLibrary, planLibraryExecution, planWeaponRibbons } from '../../src/index.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { band, programDefinition, trailDefinition } from '../spline/program.ts'
import { sword } from './effect.ts'

const options = { pool: { mode: 'required' }, maxPlays: 2, maxRibbons: 4, capabilities: { compute: true } }
const blade = compileEffect(sword())
const plan = (overrides = {}, p = blade) => planWeaponRibbons([p], { ...options, ...overrides })
function pointer(expected) {
  return err => {
    assert.equal(err.pointer, expected, String(err))
    return true
  }
}

test('one weapon window needs one finite history per owner and no streamed vertices', () => {
  const p = plan()
  assert.equal(p.path, 'gpu')
  assert.equal(p.tracksPerSlot, 1)
  assert.equal(p.pointLimit, 64)
  assert.deepEqual(p.buffers, [80, 2080, 512, 20, 48, 24])
  assert.equal(p.deviceBytes, 5528)
  assert.equal(p.uploadBytes, 160)
  assert.equal(p.workgroups, 6)
  assert.equal(p.dispatches, 6)
  assert(Object.isFrozen(p) && Object.isFrozen(p.buffers))
  assert.deepEqual(planLibraryExecution([blade], options).ribbons, p)
  assert.equal(planLibraryExecution([blade], {}).ribbons, undefined)
  const disabled = plan({ maxRibbons: 0 })
  assert.equal(disabled.path, 'none')
  assert.equal(disabled.deviceBytes, 0)
  assert.equal(disabled.uploadBytes, 0)
})

test('repeated signals reserve the quality limit, timed children share the top-level slot', () => {
  const signal = compileEffect({
    ...sword(),
    signals: { swing: {} },
    timeline: {
      swing: { kind: 'window', on: 'swing', layer: 'edge', duration: 0.5, tail: 0.25 },
    },
  })
  const p = plan({}, signal)
  assert.equal(p.tracksPerSlot, 4)
  assert.equal(p.uploadBytes, 2 * 16 + 4 * 64)
  const weapon = { effect: sword().id, bindings: { grip: [0, 0, 0], tip: [0, 1, 0] } }
  const group = compileLibrary([
    sword(),
    { id: 'Double', parts: { first: weapon, second: { ...weapon, start: 0.2 } } },
  ])
  assert.equal(plan({}, group.get('Double')).tracksPerSlot, 2)
  assert.equal(planWeaponRibbons([...group.values()], options).tracksPerSlot, 2)
})

test('beams keep their material path, and particle and weapon slots share one budget', t => {
  const assets = createProgramResources([band])
  t.after(() => assets.dispose())
  const beam = compileEffect(programDefinition(), assets.resources)
  assert.equal(plan({}, beam).path, 'none')
  const trail = compileEffect(trailDefinition(), assets.resources)
  const library = planLibraryExecution([trail, blade], options)
  const bytes = library.pools.get(trail).unit.storageBytes
  assert(bytes > 0)
  const exact = bytes + plan().deviceBytes
  assert.equal(
    planLibraryExecution([trail, blade], { ...options, pool: { mode: 'required', maxBytes: exact } }).ribbons
      .path,
    'gpu',
  )
  assert.throws(
    () =>
      planLibraryExecution([trail, blade], { ...options, pool: { mode: 'required', maxBytes: exact - 1 } }),
    pointer('/pool/maxBytes'),
  )
})

test('required and automatic plans explain the same unsupported constraints', () => {
  for (const [overrides, at] of [
    [{ mode: 'cpu' }, '/mode'],
    [{ mode: 'vertex' }, '/mode'],
    [{ capabilities: { compute: false } }, '/pool/device'],
    [{ capabilities: { compute: true, maxBindingsPerBindGroup: 3 } }, '/pool/device'],
    [{ capabilities: { compute: true, maxStorageBuffersPerShaderStage: 3 } }, '/pool/device'],
    [{ capabilities: { compute: true, maxComputeWorkgroupSizeX: 32 } }, '/pool/device'],
    [{ capabilities: { compute: true, maxStorageBufferBindingSize: 2048 } }, '/maxRibbons'],
    [{ pool: { maxBytes: 5530 }, reservedBytes: 3 }, '/pool/maxBytes'],
  ]) {
    const withMode = mode => ({ ...overrides, pool: { ...overrides.pool, mode } })
    assert.throws(() => plan(withMode('required')), pointer(at))
    const fallback = plan(withMode('auto'))
    assert.equal(fallback.path, 'standard')
    assert.equal(fallback.pointer, at)
    assert(fallback.reason.length > 0)
  }
  assert.throws(() => plan({ maxRibbons: -1 }), pointer('/maxRibbons'))
  assert.throws(() => plan({ maxRibbons: 16385 }), pointer('/maxRibbons'))
  assert.throws(() => plan({ maxPlays: 0 }), pointer('/maxPlays'))
  assert.throws(() => plan({ reservedBytes: -1 }), pointer('/pool/maxBytes'))
})

test('age precision is bounded by the tail, independently of elapsed playback time', () => {
  const effect = sword()
  effect.timeline.sweep.start = 5100
  effect.timeline.sweep.tail = 0xffff_ffff / 1e6
  assert.equal(plan({}, compileEffect(effect)).path, 'gpu')
  effect.timeline.sweep.tail += 0.000001
  const p = compileEffect(effect)
  assert.throws(() => plan({}, p), pointer('/timeline/sweep/tail'))
  const fallback = plan({ pool: { mode: 'auto' } }, p)
  assert.equal(fallback.pointer, '/timeline/sweep/tail')
  assert.match(fallback.reason, /microsecond/)
})
