import type { Node } from 'three/webgpu'
import { float, hash, mix, smoothstep, uint, vec2 } from 'three/tsl'
import { argument, options, type FunctionInput, type FunctionOptions } from './inputs.ts'

type Scalar = FunctionInput<'float'>
type UV = FunctionInput<'vec2'>
type Direction = FunctionInput<'vec3'>

/** Continuous [0,1] value noise. Use an integer seed, preferably 0…65535. */
export function valueNoise2D(uv: UV, opts?: FunctionOptions<'valueNoise2D'>): Node<'float'> {
  const { scale, seed } = options('valueNoise2D', opts)
  const p = argument('uv', 'vec2', uv).mul(scale)
  const c = p.floor()
  const f = p.fract()
  const w = f.mul(f).mul(f.mul(-2).add(3))
  const corner = (x: number, y: number) => {
    const a = c.x.add(x).toInt().toUint().mul(uint(1597334677))
    const b = c.y.add(y).toInt().toUint().mul(uint(3812015801))
    // Addition avoids mirrored odd-coordinate pairs produced by XORing axes.
    return hash(a.add(b).bitXor(seed.toUint()))
  }
  return mix(mix(corner(0, 0), corner(1, 0), w.x), mix(corner(0, 1), corner(1, 1), w.x), w.y)
}

/** Piecewise linear HDR ramp. Output remains in linear RGB. */
export function heatRamp(heat: Scalar, opts?: FunctionOptions<'heatRamp'>): Node<'vec3'> {
  const { cold, warm, hot, pivot } = options('heatRamp', opts)
  const t = argument('heat', 'float', heat).saturate()
  const k = pivot.clamp(0.0001, 0.9999)
  const warmup = mix(cold, warm, t.div(k).saturate())
  return mix(warmup, hot, t.sub(k).div(k.oneMinus()).saturate())
}

const tau = Math.PI * 2

/** x = CCW angle in turns, y = radius in original UV units. */
export function polarUV(uv: UV, opts?: FunctionOptions<'polarUV'>): Node<'vec2'> {
  const { center, rotation } = options('polarUV', opts)
  const p = argument('uv', 'vec2', uv).sub(center)
  const radius = p.length()
  // atan2(0,0) is indeterminate, even in an unevaluated select branch.
  const x = radius.equal(0).select(float(1), p.x)
  const angle = p.y.atan(x).div(tau).add(rotation).fract()
  return vec2(angle, radius)
}

/** Compact rotation around center, smooth at the outer boundary. */
export function swirlUV(uv: UV, opts?: FunctionOptions<'swirlUV'>): Node<'vec2'> {
  const { center, radius, turns } = options('swirlUV', opts)
  const position = argument('uv', 'vec2', uv)
  const p = position.sub(center)
  const r = p.length()
  const a = smoothstep(0, radius.max(1e-12), r).oneMinus().mul(turns).mul(tau)
  const c = a.cos(),
    s = a.sin()
  const rotated = vec2(p.x.mul(c).sub(p.y.mul(s)), p.y.mul(c).add(p.x.mul(s)))
  return r.lessThan(radius).select(center.add(rotated), position)
}

/** Scroll and distort without wrapping. Sampling at the returned coordinates
 * moves the visible pattern in the direction of velocity. */
export function flowUV(uv: UV, opts?: FunctionOptions<'flowUV'>): Node<'vec2'> {
  const { time, velocity, warp, strength } = options('flowUV', opts)
  return argument('uv', 'vec2', uv).sub(velocity.mul(time)).add(warp.mul(strength))
}

/** x = retained coverage, y = inner edge coverage. The same field sample drives
 * both channels. Width zero disables emission without changing coverage. */
export function dissolveEdge(field: Scalar, opts?: FunctionOptions<'dissolveEdge'>): Node<'vec2'> {
  const { progress, width, softness } = options('dissolveEdge', opts)
  const t = progress.saturate()
  const s = softness.saturate(),
    w = width.saturate()
  const threshold = t.mul(s.mul(2).add(1)).sub(s)
  const distance = argument('field', 'float', field).saturate().sub(threshold)
  const retain = (d: Node<'float'>) => {
    const edge = s.max(1e-12)
    return s.greaterThan(0).select(smoothstep(edge.negate(), edge, d), d.greaterThanEqual(0).toFloat())
  }
  const body = retain(distance)
  const rim = body
    .sub(retain(distance.sub(w)))
    .saturate()
    .mul(smoothstep(0, w.add(s).max(1e-12), t))
  return t.lessThanEqual(0).select(vec2(1, 0), t.greaterThanEqual(1).select(vec2(0), vec2(body, rim)))
}

/** Two-sided grazing mask. Normal and view must share a coordinate system. */
export function fresnelMask(
  normal: Direction,
  view: Direction,
  opts?: FunctionOptions<'fresnelMask'>,
): Node<'float'> {
  const { power } = options('fresnelMask', opts)
  const n = argument('normal', 'vec3', normal)
  const v = argument('view', 'vec3', view)
  const length = n.length().mul(v.length())
  const cosine = n.dot(v).abs().div(length.max(1e-20)).saturate()
  return length.greaterThan(0).select(cosine.oneMinus().pow(power.max(0.001)), float(0))
}

/** U follows the trail. V spans its width from 0 to 1, centered at .5. */
export function ribbonMask(uv: UV, opts?: FunctionOptions<'ribbonMask'>): Node<'float'> {
  const { start, end, feather, width, softness } = options('ribbonMask', opts)
  const p = argument('uv', 'vec2', uv)
  const interior = (distance: Node<'float'>, span: Node<'float'>, fade: Node<'float'>) => {
    const radius = span.mul(0.5)
    const reach = fade.min(radius)
    const soft = smoothstep(0, reach.max(1e-12), distance)
    const hard = distance.greaterThanEqual(0).toFloat()
    return span.greaterThan(0).select(reach.greaterThan(0).select(soft, hard), float(0))
  }
  const u = interior(p.x.sub(start).min(end.sub(p.x)), end.sub(start), feather)
  const v = interior(width.mul(0.5).sub(p.y.sub(0.5).abs()), width, softness)
  return u.mul(v)
}

/** Box-filtered periodic pulse. Omit footprint only in a fragment graph.
 * Supply the *full* pixel span in cycles in compute/vertex graphs. */
export function stripeMask(phase: Scalar, opts?: FunctionOptions<'stripeMask'>): Node<'float'> {
  const p = argument('phase', 'float', phase)
  const { duty, footprint } = options('stripeMask', opts, () => p.fwidth())
  const d = duty.saturate(),
    w = footprint.max(0)
  // Integrate whole cycles first. The remainder crosses at most one seam.
  const rem = w.fract()
  const start = p.fract().sub(w.mul(0.5)).fract()
  const a = d.sub(start).clamp(0, rem)
  const b = rem.sub(start.oneMinus()).clamp(0, d)
  const mean = w.floor().mul(d).add(a).add(b).div(w.max(1e-12)).saturate()
  return w.greaterThan(1e-12).select(mean, p.fract().lessThan(d).toFloat())
}

/** Fade high-frequency detail as more coordinate units fall into one pixel.
 * For an explicit span the graph needs no derivatives or fragment context. */
export function detailVisibility(coord: Scalar, opts?: FunctionOptions<'detailVisibility'>): Node<'float'> {
  const x = argument('coord', 'float', coord)
  const { start, end, footprint } = options('detailVisibility', opts, () => x.fwidth())
  const lo = start.max(0)
  // Work relative to lo so that an epsilon-sized transition is still
  // representable when lo + epsilon would round back to lo in float32.
  return smoothstep(0, end.sub(lo).max(1e-7), footprint.max(0).sub(lo)).oneMinus()
}
