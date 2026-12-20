import assert from 'node:assert/strict'
import test from 'node:test'
import { VfxPlayer, compileEffect } from '../../src/index.ts'
import { library, charge, example } from '../composition/support.mjs'
import { start } from '../replay/host.ts'
import { cast } from './inputs.ts'

function measure(input) {
  const programs = {
    FX_Qigong: charge(),
    pairedSwords: compileEffect(example('sword/duet'), library(example('sword/impact'))),
  }
  const player = new VfxPlayer()
  const session = start(
    { play: (id, options) => player.play(programs[id], options), update: dt => player.update(dt) },
    input.seeds,
  )
  let us = 0,
    tick = 0
  const transitions = []
  function observe(dt) {
    us += Math.round(dt * 1e6)
    const children = [session.swords, session.charge].flatMap(h => h.frame.parts.map(p => p.key)).join('/')
    if (children !== transitions.at(-1)?.[3]) transitions.push([tick, us, player.activeCount, children])
    tick++
  }
  try {
    for (const item of input.ticks) {
      session.step(item)
      observe(item.dt)
    }
    assert(session.swords.sendEvent('end', { id: input.release }))
    for (const dt of input.drain) {
      player.update(dt)
      observe(dt)
    }
    assert.equal(player.activeCount, 0)
    return {
      tick,
      us,
      transitions,
      saved: { ...session.recording, release: input.release, drain: input.drain },
    }
  } finally {
    player.dispose()
  }
}
test('a serialized dual-sword and charge cast drains both roots and the two swords separately', () => {
  const original = cast()
  const first = measure(original)
  assert.equal(first.tick, 141)
  assert.equal(first.us, 2323333)
  assert.deepEqual(first.transitions, [
    [0, 16666, 2, 'left/right/core/streams'],
    [28, 466700, 2, 'left/right/streams/muzzle'],
    [76, 1256666, 2, 'left/right/muzzle'],
    [83, 1373333, 2, 'left/muzzle'],
    [96, 1589999, 1, 'muzzle'],
    [124, 2056666, 0, ''],
  ])
  const cloned = JSON.parse(JSON.stringify(first.saved))
  assert.deepEqual(measure(cloned), first)
  original.ticks[4].events[0].info.data.point[0] += 1
  assert.notDeepEqual(original, first.saved)
  assert.deepEqual(first.saved, cloned)
})
