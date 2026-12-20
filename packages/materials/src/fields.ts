import { Vector3, type Node } from 'three/webgpu'
import { float, fwidth, positionLocal, uniform, vec3 } from 'three/tsl'
import type { Color3 } from './parameters.ts'

/** Local units to noise coordinates. Offsetting the lattice leaves its scale unchanged. */
export function localField() {
  const scale = uniform(0)
  const seed = uniform(0)
  const time = uniform(0)
  const tint = uniform(new Vector3())
  const offset = vec3(0.75487767, 0.56984029, 0.43857902).mul(seed).fract().mul(31.7)
  const point = positionLocal.mul(scale).add(offset)
  return { scale, seed, time, tint, point }
}

export function readColor(value: Vector3): Color3 {
  return Object.freeze(value.toArray())
}

/**
 * Fragment-only Gaussian profile in field units. Broaden subpixel lines while
 * reducing peak brightness. Measure the slope before folding periodic phases.
 */
export function glowBand(phase: Node<'float'>, radius: Node<'float'> | number, periodic = false) {
  const width = typeof radius === 'number' ? float(radius) : radius
  const pixel = fwidth(phase).mul(0.38)
  const spread = width.mul(width).add(pixel.mul(pixel)).sqrt()
  const distance = periodic ? phase.add(0.5).fract().sub(0.5) : phase
  const x = distance.div(spread)
  return x.mul(x).negate().exp2().mul(width.div(spread))
}
