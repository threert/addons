import type { Stage } from './stage.ts'
import { add, cos, cross, exp, light, linear, max, min, scale, sin, sub, up, vec } from './math.ts'

function fleck(k: number) {
  const n = (Math.imul(k, 747796405) + 2891336453) >>> 0
  return (Math.imul(n ^ (n >>> 16), 2246822519) & 65535) / 65536
}

export const hitRadius = 14,
  hitLife = 0.82

export function drawStrike(s: Stage, age: number) {
  if (age < 0 || age >= hitLife) return
  const { target, eye, sky, back } = s
  const view = sub(eye, target),
    dist = view.length()
  if (dist < 0.68 || view.dot(s.view) > hitRadius) return
  view.normalize()
  const right = cross(sky, view).normalize(),
    vertical = cross(view, right)
  const u = max(0, age / hitLife),
    fade = 1 - u,
    flash = exp(-8.4 * u)
  const size = 3.2 * (0.51 + 0.49 * flash)
  const o = add(target, view, min(0.23, 0.016 * dist))
  back.quad(
    o,
    scale(right, size),
    scale(vertical, size),
    21,
    0,
    [0, 0, 0, 0],
    light([1, 0.6392, 0.7976, 1], flash * fade * 3.7),
  )
  for (let j = 0; j < 23; j++) {
    const id = 17 + j * 37,
      h = fleck(id),
      g = fleck(id + 1)
    const spin = j * 2.4 + g * 0.71 + u * 2.7,
      x = cos(spin),
      z = sin(spin)
    const r = (0.46 + 0.52 * h) * u * (2 - u) * hitRadius
    const at = add(target, vec(x, 0, -z), r).addScaledVector(up, hitRadius * u * (g + 0.25))
    const axis = linear(right, x, vertical, z),
      normal = linear(vertical, x, right, -z)
    const color = light([1, 0.18, 0.54, 1], (1.1 + g * 5.3) * fade * fade * 1.7)
    back.quad(at, axis.multiplyScalar(0.48), normal.multiplyScalar(0.26), 22, 0, [0, 0, 0, 0], color)
  }
}
