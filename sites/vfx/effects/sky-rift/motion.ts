import * as T from 'three/webgpu'
import type { Host } from '../../stage/cast.ts'
import { V } from './timeline.ts'

export const Kind = {
  Star: 0,
  Ice: 1,
  Heart: 2,
  Soft: 3,
  Spark: 4,
  Ring: 5,
  Shock: 6,
  Column: 7,
  Dust: 8,
  ScarSpark: 9,
} as const
export const groundRight = new V(1, 0, 0),
  groundUp = new V(0, 0, -1)
export const tau = Math.PI * 2
export const airDrag = (age: number, damping: number) => (1 - Math.exp(-damping * age)) / damping
export function sphere(v: T.Vector3, u: number, a: number) {
  const h = 2 * u - 1,
    r = Math.sqrt(1 - h * h)
  return v.set(r * Math.cos(a), h, -r * Math.sin(a))
}
function cubic(t: number, a: number, b: number, da: number, db: number) {
  return a + (b - a) * t * t * (3 - 2 * t) + t * (1 - t) * (da * (1 - t) - db * t)
}
export function curve(t: number, a: number, k: number, b: number, c: number) {
  const m = ((b - a) / k + (c - b) / (1 - k)) * 0.5
  return t < k ? cubic(t / k, a, b, b - a, k * m) : cubic((t - k) / (1 - k), b, c, (1 - k) * m, c - b)
}
export function alpha(t: number, a: number, k: number, b: number, c: number) {
  return t < k ? a + (b - a) * (t / k) : b + (c - b) * ((t - k) / (1 - k))
}
export function lightState(h: Host) {
  const lamps = h.state?.lamps.value.elements,
    colors = h.state?.colors.value.elements
  const scores = new Float32Array(4)
  return {
    clear() {
      scores.fill(0)
      lamps?.fill(0)
      colors?.fill(0)
    },
    lamp(p: T.Vector3, range: number, power: number) {
      if (!lamps || !colors || power <= 0) return
      let slot = 0
      for (let i = 1; i < 4; i++) if (scores[i]! < scores[slot]!) slot = i
      if (scores[slot]! >= power) return
      scores[slot] = power
      const j = slot * 4
      lamps[j] = p.x
      lamps[j + 1] = p.y
      lamps[j + 2] = p.z
      lamps[j + 3] = 1 / (range * range)
      colors[j] = 0.55 * power
      colors[j + 1] = 0.8 * power
      colors[j + 2] = power
    },
  }
}
