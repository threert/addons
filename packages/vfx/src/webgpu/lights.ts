import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import type { Vec3 } from '../types.ts'
import type { LampUniforms } from './contracts.ts'

export interface LampJob {
  id: string
  center: Vec3
  radius: number
  gain: number
  tint: Vec3
  rank: number
}

function clear(target: LampUniforms) {
  target.lamps.value.elements.fill(0)
  target.colors.value.elements.fill(0)
  target.charge.value = 0
}

/** A fixed number of scene lights keeps the host's lit shader layout stable.
 * Empty slots have zero intensity and never enable a shadow map. */
export function lightPool(root: T.Group, capacity: number) {
  const pool = Array.from({ length: capacity }, (_, index) => {
    const light = new T.PointLight(0, 0, 1, 2)
    light.name = 'VFX point ' + index
    root.add(light)
    return light
  })
  let prior: LampUniforms | undefined
  function draw(jobs: LampJob[], target?: LampUniforms) {
    if (jobs.length > capacity) throw RangeError('Too many granted point lights')
    if (prior && prior !== target) clear(prior)
    if (target) clear(target)
    prior = target
    // Stable at equal rank. Reuse the player's envelope, tail and linear
    // colour exactly once, including for the optional four-lamp matrix ABI.
    jobs.sort((a, b) => b.rank - a.rank)
    for (let i = 0; i < pool.length; i++) {
      const light = pool[i],
        job = jobs[i]
      if (!job) {
        light.intensity = 0
        light.color.setRGB(0, 0, 0)
        continue
      }
      const { center, tint, radius, gain } = job
      light.position.fromArray(center)
      light.color.setRGB(...tint)
      light.intensity = gain
      light.distance = radius
      if (!target || i >= 4) continue
      const p = target.lamps.value.elements,
        c = target.colors.value.elements
      const k = 4 * i
      p[k] = center[0]
      p[k + 1] = center[1]
      p[k + 2] = center[2]
      p[k + 3] = 1 / (radius * radius)
      c[k] = tint[0] * gain
      c[k + 1] = tint[1] * gain
      c[k + 2] = tint[2] * gain
      target.charge.value = 1
    }
    return target ? Math.min(4, jobs.length) : 0
  }
  function dispose() {
    const target = prior,
      allocated = pool.splice(0)
    prior = undefined
    for (const light of allocated) light.intensity = 0
    releaseDrawResources([
      target && (() => clear(target)),
      ...allocated.flatMap(light => [() => light.removeFromParent(), light]),
    ])
  }
  return { draw, dispose }
}
