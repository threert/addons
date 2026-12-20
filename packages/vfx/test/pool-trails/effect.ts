import { trailDefinition } from '../spline/program.ts'
import type { EffectDefinition } from '../../src/types.ts'

/** Two independently displaced strips, sampled from one deterministic launch.
 * Uniform acceleration at 120 Hz gives x(t)=-1+4t(t+1/120). */
export function strips(count = 1) {
  const effect = trailDefinition()
  const layer = effect.layers!.unit
  if (layer.type !== 'emitter') throw Error('Expected a particle layer')
  const p = layer.settings
  delete p.motion.velocity
  p.motion.position = [-1, 0, 0]
  p.motion.gravity = [8, 0, 0]
  effect.timeline = { launch: { kind: 'burst', layer: 'unit', count } }
  const upper = p.output,
    lower = p.outputs!.lower
  if (upper.shape.kind !== 'trail' || lower.shape.kind !== 'trail') throw Error('Expected two strips')
  lower.shape.dieWithParticles = true
  lower.shape.sizeAffectsWidth = true
  lower.shape.inheritParticleColor = false
  lower.size = [
    [0, 1],
    [1, 0.5],
  ]
  lower.opacity = [
    [0, 1],
    [1, 0.2],
  ]
  return { effect, layer, p, upper, lower, top: upper.shape, bottom: lower.shape }
}

export function attached(): EffectDefinition {
  const { effect, layer, top } = strips()
  effect.bindings = { joint: { type: 'point3', space: 'world', missing: 'freeze' } }
  layer.inputs = { position: { binding: 'joint' } }
  top.space = 'local'
  return effect
}
