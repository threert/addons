import { lineage } from '../events/lineage.ts'
import type { EffectDefinition } from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'

export function scheduled() {
  const doc = lineage()
  doc.id = 'DelayedReaction'
  const t = doc.timeline!
  t.launch.start = 0.001337
  Object.assign(t.ignition, { start: 0.012345, every: 0.033333, duration: 0.1 })
  Object.assign(t.halo, { start: 0.004121, every: 0.021, duration: 0.042 })
  t.spray.start = 0.013
  return doc
}

/** Two independent clocks share one destination with an immediate edge.
 * The twelfth pulse exercises decimal event IDs in the next generation. */
export function mixed() {
  const doc = scheduled()
  doc.id = 'MixedClocks'
  const t = doc.timeline!
  t.launch = { kind: 'burst', layer: 'rocket', count: 1, start: 0.001337 }
  t.ignition = { kind: 'burst', layer: 'flash', count: 1, on: 'born', every: 0.001, duration: 0.012 }
  t.tracer = {
    kind: 'burst',
    layer: 'flash',
    count: 1,
    on: 'born',
    start: 0.003111,
    every: 0.002,
    duration: 0.008,
  }
  t.jump = { kind: 'burst', layer: 'flash', count: 1, on: 'born' }
  doc.data!.tables = { ticks: { key: 'uint' } }
  doc.data!.emitters!.flash.attributes!.pulse = {
    type: 'uint',
    init: { table: 'ticks', column: 'key', row: 'batch' },
  }
  return doc
}

export function overflow(): EffectDefinition {
  const parent = particle(),
    child = particle()
  parent.lifetime = 0.02
  child.lifetime = 0.004
  return {
    id: 'QueueOverflow',
    finish: 'manual',
    signals: { fire: { point: 'point3', normal: 'direction3' } },
    layers: {
      parent: { type: 'emitter', settings: parent, simulation: { onBirth: 'fire' } },
      child: {
        type: 'emitter',
        settings: child,
        simulation: { hz: 1000 },
        inputs: { position: { event: 'point' } },
      },
    },
    timeline: {
      root: { kind: 'burst', layer: 'parent', count: 300 },
      first: {
        kind: 'burst',
        layer: 'child',
        count: 2,
        on: 'fire',
        start: 0.05,
        every: 0.001,
        duration: 0.003,
      },
    },
  }
}
export function refill(): EffectDefinition {
  const def = overflow()
  def.id = 'QueueRefill'
  const { parent, child } = def.layers!
  if (parent.type !== 'emitter' || child.type !== 'emitter') throw Error('Expected emitters')
  parent.simulation = { hz: 1000, onBirth: 'fire' }
  parent.settings.lifetime = 0.002
  child.settings.lifetime = 0.25
  def.timeline!.root = { kind: 'burst', layer: 'parent', count: 101, every: 0.001, duration: 0.009 }
  def.timeline!.first = {
    kind: 'burst',
    layer: 'child',
    count: 2,
    on: 'fire',
    start: 0.003,
    every: 0.001,
    duration: 0.002,
  }
  return def
}

export function impact(): EffectDefinition {
  const def = overflow()
  def.id = 'Impact'
  def.finish = 'idle'
  def.surfaces = { wall: { kind: 'plane' } }
  const { parent, child } = def.layers!
  if (parent.type !== 'emitter' || child.type !== 'emitter') throw Error('Expected emitters')
  parent.simulation = { hz: 120, contact: { surface: 'wall', response: 'kill', signal: 'fire' } }
  parent.settings.lifetime = 0.1
  parent.settings.motion.speed = [2, 2]
  parent.inputs = { direction: [0, -1, 0], position: [0, 0.093, 0] }
  child.inputs = { position: { event: 'point' }, direction: { event: 'normal' } }
  child.settings.motion.speed = [1, 1]
  child.settings.lifetime = 0.19
  def.timeline!.root = { kind: 'burst', layer: 'parent', count: 1 }
  def.timeline!.first = {
    kind: 'burst',
    layer: 'child',
    count: 1,
    on: 'fire',
    start: 0.021111,
    every: 0.004999,
    duration: 0.015,
  }
  return def
}
export function late(): EffectDefinition {
  const def = overflow()
  def.id = 'LongClock'
  const { parent, child } = def.layers!
  if (parent.type !== 'emitter' || child.type !== 'emitter') throw Error('Expected emitters')
  parent.simulation = { hz: 1, onBirth: 'fire' }
  parent.settings.lifetime = 0.05
  child.simulation = { hz: 1 }
  child.settings.lifetime = 5
  def.timeline!.root = { kind: 'burst', layer: 'parent', count: 1, start: 4294.913579 }
  def.timeline!.first = {
    kind: 'burst',
    layer: 'child',
    count: 1,
    on: 'fire',
    start: 0.123456,
    every: 1.000005,
    duration: 2.000011,
  }
  def.timeline!.immediate = { kind: 'burst', layer: 'child', count: 1, on: 'fire' }
  return def
}
