import { check } from './error.ts'
import { large, type EmitterProfile, type Curve } from './model.ts'
import { record } from './source.ts'

/** Each point lives for a multiple of that particle's sampled lifetime.
 * The width curve runs from the newest point to the oldest point. */
export interface TrailProfile {
  lifetime: number
  minVertexDistance: number
  space: 'local' | 'world'
  dieWithParticles: boolean
  sizeAffectsWidth: boolean
  inheritParticleColor: boolean
  width: Curve
}

/** Upper bound used by the player to retain a batch after its last head dies. */
export function trailDuration(profile: TrailProfile, particleLife: number) {
  return profile.dieWithParticles ? particleLife : particleLife + profile.lifetime * particleLife
}

/** The longest tail that may survive a collision, relative to sampled life. */
export function retainedTrail(profile: EmitterProfile) {
  let span = 0
  for (const { shape } of [profile.output, ...Object.values(profile.outputs ?? {})]) {
    if (shape.kind === 'trail' && !shape.dieWithParticles) span = Math.max(span, shape.lifetime)
  }
  return span
}

/** Hold a logical birth until its final output has expired. */
export function emitterDuration(profile: EmitterProfile) {
  const life = large(profile.lifetime)
  return life + life * retainedTrail(profile)
}

type CurveValidator = (v: unknown, path: string, min: number, max: number) => void
export function validateTrail(
  value: unknown,
  path: string,
  curve: CurveValidator,
): asserts value is TrailProfile & { kind: 'trail' } {
  const flags = ['dieWithParticles', 'sizeAffectsWidth', 'inheritParticleColor']
  record(value, path, ['kind', 'lifetime', 'minVertexDistance', 'space', 'width', ...flags])
  check(value.kind === 'trail', path + '/kind', 'expected trail')
  const { lifetime, minVertexDistance, space } = value
  check(
    typeof lifetime === 'number' && lifetime > 0 && lifetime <= 120,
    path + '/lifetime',
    'expected a positive lifetime multiplier up to 120',
  )
  check(
    typeof minVertexDistance === 'number' && minVertexDistance >= 0 && minVertexDistance <= 1e4,
    path + '/minVertexDistance',
    'expected a distance in metres from 0 to 10000',
  )
  check(space === 'local' || space === 'world', path + '/space', 'expected local or world')
  for (const key of flags) check(typeof value[key] === 'boolean', path + '/' + key, 'expected a boolean')
  curve(value.width, path + '/width', 0, 1e3)
}
