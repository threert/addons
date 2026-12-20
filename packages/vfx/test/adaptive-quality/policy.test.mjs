import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect } from '../../src/compiler.ts'
import { EffectError } from '../../src/error.ts'
import { VfxPlayer } from '../../src/player.ts'
import { QualityFrame } from '../../src/quality/index.ts'
import { estimate, playPriority, prepareEffect } from '../../src/quality/adaptive.ts'
import { layerRequest } from '../../src/quality/protected.ts'
import { AdaptiveQuality } from '../../src/webgpu/adaptive-quality.ts'
import { spell, spells } from './effect.ts'
import { spec } from '../spec.ts'

const compile = def =>
  compileEffect(def, { materials: new Map([['frost', spec('frost')]]), meshes: new Set() })
const full = compile(spell(true)),
  low = compile(spell(false))
const byTier = tier => (tier.world === 'full' ? full : low)
const at = path => error => error instanceof EffectError && error.pointer === path

test('route pressure, protection and fallback independently of host record mutation', () => {
  const template = structuredClone(spells)
  template.tiers.splice(1, 0, { world: 'middle', effect: 'Spell' })
  const effect = prepareEffect('spell', template, byTier)
  template.protectedLayers.length = template.tiers.length = 0
  assert.deepEqual(
    effect.tiers.map(t => t.world),
    ['full', 'middle', 'low'],
  )
  assert.equal(effect.desired(1, 'normal'), 1)
  assert.equal(effect.desired(1, 'background'), 2)
  assert.equal(effect.desired(8, 'critical'), 0)
  assert.ok(playPriority('critical', -1e24) > playPriority('normal', 1e24))
  assert.ok(playPriority('normal', -1e24) > playPriority('background', 1e24))
  assert.deepEqual(effect.hidden(0, 2, 'critical'), [])
  assert.deepEqual(effect.hidden(0, 1, 'normal'), ['pulse', 'dust'])
  assert.deepEqual(effect.hidden(1, 1, 'normal'), ['pulse'])
  assert.deepEqual(effect.hidden(1, 0, 'normal'), [])
  assert.equal(effect.select(0, 'critical', key => key === 'middle').reason, 'capacity')
  assert.equal(effect.select(2, 'background', key => key === 'full').tier, 0)
  assert.equal(
    effect.select(2, 'normal', () => false),
    undefined,
  )
  const forecast = estimate(effect, 0, effect.hidden(0, 1, 'normal'))
  assert.equal(forecast.protected.particles, 3)
  assert.equal(forecast.primary.particles, 12)
  assert.equal(forecast.demand.particles, 12)
})

test('tier interfaces and named protection are validated before admission', () => {
  const invalid = spell(false)
  invalid.signals.pulse.other = 'point3'
  const mismatch = compile(invalid)
  for (const [options, pointer] of [
    [{ protectedLayers: ['dust'] }, 'tiers/1/effect'],
    [{ protectedLayers: ['hero', 'hero'] }, 'protectedLayers/1'],
    [{ detailLayers: ['hero'] }, 'detailLayers'],
    [{ detailLayers: ['missing'] }, 'detailLayers'],
    [{ tiers: [spells.tiers[0], spells.tiers[0]] }, 'tiers/1'],
    [{ tiers: [] }, 'tiers'],
  ])
    assert.throws(
      () => prepareEffect('spell', { ...spells, ...options }, byTier),
      at('/adaptive/effects/spell/' + pointer),
    )
  assert.throws(
    () => prepareEffect('spell', spells, t => (t.world === 'full' ? full : mismatch)),
    at('/adaptive/effects/spell/tiers/1/signals'),
  )
})

// Run the real player and allocator without WebGPU. Hardware coverage exercises
// the same calls through VfxRuntime, pool commands and actual draws.
function runtime(program, maxPlays = 2, particles = 200) {
  const player = new VfxPlayer(),
    quality = new QualityFrame(),
    views = new Map()
  let serial = 0
  return {
    maxPlays,
    generation: 1,
    graphics: { quality, limits: { particles } },
    program() {
      return program
    },
    get activeCount() {
      return player.activeCount
    },
    play(_, options = {}) {
      const id = 'play' + ++serial
      const handle = player.play(program, {
        createOutput: () => ({
          update() {},
          dispose() {
            views.delete(handle)
          },
        }),
      })
      views.set(handle, { id, priority: options.priority ?? 0 })
      return handle
    },
    playId(handle) {
      return views.get(handle)?.id
    },
    update(dt, frame) {
      quality.begin(undefined, frame, { particles })
      player.update(dt)
      for (const [h, { id, priority }] of views) {
        for (const [index, b] of h.frame.bursts.entries()) {
          if (frame.visible?.(id, b.layer) === false) continue
          quality.request(
            layerRequest(quality, id, b.layer, {
              id: id + '/' + b.layer + '/' + index,
              kind: 'particles',
              count: b.count,
              importance: program.layers[b.layer].settings.importance,
              priority,
              group: id,
            }),
          )
        }
      }
      return { quality: quality.resolve() }
    },
  }
}

function setup(options = {}, a = runtime(full), b = runtime(low)) {
  const inputs = {
    worlds: { full: { runtime: a }, low: { runtime: b } },
    effects: { spell: spells },
    performance: {
      levels: [1, 0.5],
      budgets: { particles: 256 },
      targetCpuMs: 10,
      targetGpuMs: 10,
      targetQueueMs: 10,
      restoreAfter: 2,
      degradeAfter: 2,
      cooldown: 1,
      smoothing: 1,
    },
  }
  const adaptive = new AdaptiveQuality({ ...inputs, ...options })
  return { inputs, adaptive, a, b }
}

test('one global budget, stable handles and hysteretic recovery under shuffled clocks', () => {
  const { adaptive: c, a, b } = setup()
  a.graphics.quality.trace = b.graphics.quality.trace = true
  assert.equal(c.maxPlays, 4)
  const first = c.play('spell')
  const critical = c.play('spell', { importance: 'critical' })
  const signal = reading => assert.equal(c.observe({ frame: c.frame, ...reading }), true)
  assert.equal(c.update(0.01).draws.full.quality.drawn, 126)
  signal({ gpuMs: 11 })
  assert.equal(c.level, 0)
  c.update(0.01)
  signal({ cpuMs: 15 })
  assert.equal(c.level, 1)
  assert.equal(c.observe({ frame: 1, gpuMs: 9 }), false)
  assert.equal(c.route(first).tier, 0)
  assert.deepEqual(c.route(first).hiddenLayers, ['pulse', 'dust'])
  assert.deepEqual(c.route(critical).hiddenLayers, [])
  const bg = c.play('spell', { importance: 'background' })
  assert.equal(c.route(bg).reason, 'timing')
  assert.equal(c.route(bg).tier, 1)
  const third = c.play('spell')
  assert.throws(() => c.play('spell'), at('/plays'))
  const tight = c.update(0.01, { budget: 12 })
  assert.equal(tight.stats.granted.particles, 12)
  assert.deepEqual([tight.grants.full.budgets.particles, tight.grants.low.budgets.particles], [6, 6])
  for (const w of [a, b]) {
    const rows = w.graphics.quality.requests()
    assert.equal(rows.filter(row => row.drawn).length, 2)
    assert.ok(rows.every(row => row.drawn === (row.id.includes('/hero/') ? 3 : 0)))
    assert.equal(w.graphics.quality.trace, true)
  }
  signal({ queueMs: 1 }) // cooldown
  const zero = c.update(0, { budget: 0 })
  assert.equal(zero.stats.granted.particles, 0)
  signal({ queueMs: 1 })
  const more = c.update(0)
  assert.equal(more.draws.full.quality.drawn + more.draws.low.quality.drawn, 88)
  signal({ cpuMs: 2 })
  assert.equal(c.level, 0)
  assert.equal(c.route(third).tier, 1)
  assert.equal(c.update(0).draws.full.quality.drawn, 126)
  assert.equal(first.time, 0.03)
  first.stop('kill')
  assert.equal(c.route(first), undefined)
  assert.equal(c.route(c.play('spell')).world, 'full')
  c.dispose()
  assert.equal(a.activeCount + b.activeCount, 0)
  assert.throws(() => c.play('spell'), at('/adaptive'))
})

test('world caps redistribute surplus and host visibility never unprotects other plays', () => {
  const { adaptive: c, a } = setup({}, runtime(full, 2, 8))
  a.graphics.quality.trace = true
  c.play('spell')
  c.play('spell')
  const fall = c.play('spell')
  assert.equal(c.route(fall).reason, 'capacity')
  const frame = c.update(0, { budget: 0, budgets: { particles: 13 } })
  assert.equal(frame.grants.full.budgets.particles, 8)
  assert.equal(frame.grants.low.budgets.particles, 5)
  const masked = c.update(0.001, { visible: (_, key) => key !== 'hero' })
  assert.ok(a.graphics.quality.requests().every(row => !row.id.includes('/hero/')))
  assert.equal(masked.draws.full.quality.drawn, 8)
  c.dispose()
  assert.equal(a.activeCount, 0)
  a.graphics.quality.trace = false
  a.play('Spell')
  assert.equal(a.update(0, { budget: 3 }).quality.primaryDrawn, 3)
  assert.equal(a.graphics.quality.trace, false)
})

test('external occupancy, invalid options, stale worlds and callbacks cannot steal ownership', () => {
  const { adaptive: c, a, b, inputs } = setup()
  for (const [opts, path] of [
    [{ maxPlays: 0 }, 'maxPlays'],
    [{ worlds: { full: { runtime: a, maxPlays: 3 } } }, 'worlds/full/maxPlays'],
    [{ worlds: { full: { runtime: a }, low: { runtime: a } } }, 'worlds/low/runtime'],
    [{ worlds: { full: { runtime: a } } }, 'effects/spell/tiers/1/world'],
  ])
    assert.throws(() => new AdaptiveQuality({ ...inputs, ...opts }), at('/adaptive/' + path))
  const host = a.play('Spell')
  assert.equal(c.route(host), undefined)
  const first = c.play('spell')
  assert.equal(c.route(c.play('spell')).tier, 1)
  assert.throws(() => c.play('spell', { importance: 'essential' }), at('/play/importance'))
  assert.throws(() => c.update(0.1, { performance: {} }), at('/frame/performance'))
  assert.throws(() => c.update(0.1, { budget: -1 }), at('/frame/budget'))
  assert.throws(() => c.update(0.1, { budgets: { lights: 1.3 } }), at('/frame/budgets/lights'))
  assert.equal(first.time, 0)
  assert.equal(c.frame, 0)
  c.update(0.1, {
    visible: () => {
      assert.throws(() => c.dispose(), at('/adaptive'))
      assert.throws(() => c.play('spell'), at('/adaptive'))
      return true
    },
  })
  b.generation++
  assert.throws(() => c.update(0.1), at('/adaptive/worlds/low'))
  assert.equal(first.time, 0.1)
  c.dispose()
  c.dispose()
  assert.equal(host.state, 'playing')
  assert.equal(a.activeCount, 1)
  assert.equal(b.activeCount, 0)
  host.dispose()
})

test('spare capacity admits sudden visible work without reading mutable host budgets twice', () => {
  const { adaptive: c } = setup()
  const first = c.play('spell')
  c.play('spell')
  c.play('spell')
  c.update(0, { visible: () => false })
  let reads = 0
  const limits = {
    get particles() {
      assert.throws(() => c.update(0.2), at('/adaptive'))
      return ++reads === 1 ? 132 : 0
    },
  }
  const recovered = c.update(0.01, { budgets: limits })
  assert.equal(reads, 1)
  assert.equal(first.time, 0.01)
  assert.equal(recovered.draws.full.quality.drawn + recovered.draws.low.quality.drawn, 131)
  const tight = c.update(0.01, { budget: 9 })
  assert.equal(tight.draws.full.quality.primaryDrawn + tight.draws.low.quality.primaryDrawn, 9)
  c.dispose()
})
