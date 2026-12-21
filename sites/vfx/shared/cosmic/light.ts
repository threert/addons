import type * as T from 'three/webgpu'
import { type Cast, clamp, lerp, v3 } from './common.ts'
import type { Phases } from './common.ts'

// Match the arena's four world lights. Drops well above the visible surface
// have a lower weight than the leading edge of a body about to make contact.
interface Bulb {
  p: T.Vector3
  color: T.Vector3
  power: number
  range: number
  weight: number
  impact: number
}
export function lighting(cast: Cast) {
  const lights: Bulb[] = [],
    { state } = cast.host
  let seen = 0
  const add = (pos: T.Vector3, color: T.Vector3, power: number, range: number, impact = 0) => {
    if (power < 0.0001) return
    const b = (lights[seen] ??= { p: v3(), color, power, range, weight: 0, impact })
    b.p.copy(pos)
    b.color = color
    b.power = power
    b.range = range
    b.impact = impact
    b.weight = power / (1 + Math.max(0, pos.y - 4) ** 2 * 0.035)
    seen++
  }
  function shade(cold: boolean) {
    const points = state.lamps.value.elements,
      colors = state.colors.value.elements
    // Replaying or seeking to a quieter frame can retire several lamps.
    // The ground haze reads all four slots directly from these matrices.
    points.fill(0)
    colors.fill(0)
    lights.length = seen
    lights.sort((a, b) => b.weight - a.weight)
    for (let i = 0; i < Math.min(4, seen); i++) {
      const { p, color, power, range, impact } = lights[i]
      colors[4 * i + 3] = impact
      p.toArray(points, i * 4)
      points[4 * i + 3] = 1 / (range * range)
      for (let k = 0; k < 3; k++) colors[4 * i + k] = power * color.getComponent(k)
    }
    if (seen) {
      const { p, weight } = lights[0]
      state.target.value.copy(p)
      state.charge.value = Math.min(2.8, Math.sqrt(weight) * 0.23)
      if (cold) state.lightColor.value.set(1.36, 1.23, 1)
      else state.lightColor.value.set(2.15, 0.93, 1.2)
    } else state.charge.value = 0
    seen = 0
  }
  return { add, shade }
}

function ramp(t: number, duration: number, ...keys: number[]) {
  if (t < 0 || t >= duration) return 0
  for (let i = 2; i < keys.length; i += 2) {
    const u = t / duration
    if (u <= keys[i]) return lerp(keys[i - 1], keys[i + 1], (u - keys[i - 2]) / (keys[i] - keys[i - 2]))
  }
  return 0
}
export function quasarLights(cast: Cast, ph: Phases, from: T.Vector3, center: T.Vector3) {
  const { add, shade } = lighting(cast)
  const flash = v3(0.7, 0.55, 1),
    seed = v3(0.65, 0.45, 1),
    horizon = v3(0.6, 0.42, 1),
    nova = v3(0.75, 0.65, 1)
  const palm = v3(0.6, 0.4, 1)
  return (t: number, pos: T.Vector3, hand: T.Vector3) => {
    const a = t - ph.open
    if (cast.offset > 0 && t < 0.25) {
      const age = t + cast.offset
      add(hand, palm, 2.2 * ramp(age % 0.5, 0.5, 0, 0.7, 0.5, 1, 1, 0.7) * (1 - clamp(t / 0.25)), 4)
    }
    add(from, flash, 7 * ramp(t, 0.3, 0, 0.4, 0.15, 1, 1, 0), 8)
    if (t >= 0 && a < 0.25)
      add(pos, seed, 5 * ramp(t % 0.4, 0.4, 0, 0.8, 0.5, 1, 1, 0.8) * (1 - clamp(a / 0.25)), 9)
    add(center, flash, 30 * ramp(a, 0.7, 0, 0.3, 0.12, 1, 0.4, 0.4, 1, 0), 40)
    if (a >= 0 && t < ph.silent) add(center, horizon, 16 * ramp(a % 0.8, 0.8, 0, 0.85, 0.5, 1, 1, 0.85), 34)
    add(center, flash, 18 * ramp(t - ph.collapse, 0.8, 0, 0.6, 0.45, 1, 0.6, 0.2, 1, 0), 30)
    add(center, nova, 70 * ramp(t - ph.blast, 1.6, 0, 0.4, 0.05, 1, 0.3, 0.45, 1, 0), 80)
    shade(false)
  }
}
