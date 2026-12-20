import * as T from 'three/webgpu'
import { createMotion, createSweepLaunch, motionAngles, sweepSeeds } from '../../motion.ts'
import { initial, mix } from '../../model.ts'
import type { CompiledEmitter } from '../../types.ts'
import { launchStride } from '../../execution/resident.ts'
import { outputsOf } from '../../renderers/index.ts'
import { motionGrid } from './state/clock.ts'

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

/** Immutable per-birth records. Sampling the launch once uses exactly the
 * reference RNG, volume sampling and sRGB transfer. No host update on replay. */
export function createBirth(layer: CompiledEmitter, count: number) {
  const profile = layer.settings
  const birthStride = launchStride(profile),
    sweep = profile.motion.sweep
  const atlas = outputsOf(profile).find(([_, o]) => o.atlas?.frame === 'random')?.[1].atlas
  const buffer = new T.StorageBufferAttribute((count * birthStride) / 4, 4)
  buffer.name = 'VFX | immutable particle launches'
  function initialize(seed: number, index: number) {
    const data = buffer.array
    const sampler = createMotion(profile.motion)
    const spawn = sweep ? createSweepLaunch(profile.motion) : undefined
    const srgb = profile.startColorSpace === 'srgb'
    const base = Math.imul(index, count)
    for (let i = 0; i < count; i++) {
      const raw = mix(seed ^ layer.salt, base + i)
      const value = initial(profile, raw)
      const { p, v } = spawn ? spawn(value.seed) : sampler.sample(value.seed, 0, value.life, value.size[0])
      const { angles, rates } = motionAngles(profile.motion, value.seed)
      const n = i * birthStride
      data.set(p, n)
      data[n + 3] = angles[0]
      data.set(v, n + 4)
      data[n + 7] = angles[1]
      data.set(rates, n + 8)
      data[n + 11] = angles[2]
      data.set(value.size, n + 12)
      data[n + 15] = atlas ? Math.floor((mix(raw, 5) / 4294967296) * atlas.columns * atlas.rows) : 0
      for (let k = 0; k < 3; k++) data[n + 16 + k] = srgb ? linear(value.color[k]) : value.color[k]
      data[n + 19] = value.color[3]
      if (sweep) data.set(sweepSeeds(sweep, value.seed, value.life), n + 20)
    }
    buffer.needsUpdate = true
  }
  return {
    buffer,
    initialize,
    dispose() {
      buffer.dispose()
    },
  }
}

/** Same semi-implicit Euler grid as createMotion, once per burst. */
export function gravityWeight(age: number, birth: number, stepSeconds: number) {
  if (!age) return 0
  const { first, step, full, end } = motionGrid(age, birth, stepSeconds)
  return 0.5 * (end * end + first * first + full * step * step) - end * (end - age)
}
