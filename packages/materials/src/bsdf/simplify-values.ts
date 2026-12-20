import type { BsdfLocalFrame, BsdfRGB as RGB } from './plan.ts'
import { clamp, cross, dot, rgb } from './frame.ts'

type Frame = BsdfLocalFrame<RGB, number>
type Boundary = { roughness: number; eta: number; frame?: Frame; emissive?: RGB }
type Surface = Boundary & { color: RGB; metalColor?: RGB; metalness: number }
type Film = Boundary & { absorption: RGB; thickness: number }
export interface BsdfStackValues {
  base: Surface
  layers: (
    | { kind: 'mix'; coverage: number; optical: Surface }
    | { kind: 'coat'; coverage: number; optical: Film }
  )[]
}

const luminance = (v: RGB) => dot(v, [0.2126, 0.7152, 0.0722])
const f0 = (eta: number) => ((eta - 1) / (eta + 1)) ** 2
const through = (r: number) => (1 - r) ** 2
const floor = 1e-7
const metal = (s: Surface) => s.metalColor ?? s.color
const power = (s: Surface, r: number) => (1 - s.metalness) * r + s.metalness * luminance(metal(s))
const flat: Frame = { normal: [0, 0, 1], tangent: [1, 0, 0], anisotropy: 0 }

function normalize(v: RGB, fallback: RGB) {
  const length = Math.hypot(...v)
  return length > 1e-6 ? rgb(i => v[i] / length) : fallback
}

/** A brush axis is unchanged by a half turn. Average its doubled angle in
 * the blended tangent plane. Crossed equal-strength brushes cancel. */
function frame(a: Frame = flat, b: Frame = flat, t: number, w: number, ra: number, rb: number) {
  const normal = normalize(
    rgb(i => a.normal[i] * (1 - t) + b.normal[i] * t),
    a.normal,
  )
  const pole: RGB = Math.abs(normal[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0]
  const fallback = normalize(cross(pole, normal), flat.tangent)
  function project(v: RGB) {
    const along = dot(v, normal)
    return normalize(
      rgb(i => v[i] - normal[i] * along),
      fallback,
    )
  }
  const u = project(a.tangent),
    v = cross(normal, u),
    upper = project(b.tangent)
  const angle = Math.atan2(dot(upper, v), dot(upper, u))
  // Blend the full 2x2 slope widths. The eigenvalue gap encodes
  // anisotropy, and the smaller eigenvalue is the new GGX alpha.
  const aa = Math.max(0.045, ra) ** 2,
    ab = Math.max(0.045, rb) ** 2
  const da = (1 - w) * (1 - aa) * a.anisotropy ** 2,
    db = w * (1 - ab) * b.anisotropy ** 2
  const x = da + db * Math.cos(2 * angle),
    y = db * Math.sin(2 * angle)
  const gap = Math.hypot(x, y)
  const alpha = clamp(aa * (1 - w) + ab * w + 0.5 * (da + db - gap))
  const anisotropy = gap > 1e-6 ? Math.sqrt(clamp(gap / Math.max(floor, 1 - alpha))) : 0
  const axis = gap > 1e-6 ? 0.5 * Math.atan2(y, x) : 0
  const tangent = rgb(i => u[i] * Math.cos(axis) + v[i] * Math.sin(axis))
  return { roughness: Math.sqrt(alpha), frame: { normal, tangent, anisotropy } }
}

/**
 * Project a layer onto one energy-bounded reflector. Keep the metal RGB and
 * dielectric albedo independent, matching both normal-incidence returns.
 * The roughness moment uses GGX alpha = perceptual roughness squared.
 */
function merge(a: Surface, layer: BsdfStackValues['layers'][number]): Surface {
  const w = layer.coverage
  if (w === 0) return a
  if (layer.kind === 'mix' && w === 1) return layer.optical
  const fa = f0(a.eta),
    fb = f0(layer.optical.eta)
  const ma = a.metalness,
    ca = metal(a)
  let metalness: number, color: RGB, metalColor: RGB, r: number
  let lower: number, upper: number
  if (layer.kind === 'mix') {
    const b = layer.optical,
      mb = b.metalness,
      cb = metal(b)
    const da = (1 - ma) * (1 - w),
      db = (1 - mb) * w
    metalness = (1 - w) * ma + w * mb
    r = (da * fa + db * fb) / Math.max(floor, da + db)
    color = rgb(i =>
      clamp(
        (da * through(fa) * a.color[i] + db * through(fb) * b.color[i]) /
          Math.max(floor, (da + db) * through(r)),
      ),
    )
    metalColor = rgb(i => clamp((ma * (1 - w) * ca[i] + mb * w * cb[i]) / Math.max(floor, metalness)))
    lower = (1 - w) * power(a, fa)
    upper = w * power(b, fb)
  } else {
    const b = layer.optical
    if (fb === 0 && (b.thickness === 0 || b.absorption.every(x => x === 0))) return a
    // Two normal-incidence trips through a partial film. Its own interface
    // remains visible even if the optical depth goes to infinity.
    const tr = rgb(i => 1 - w + w * through(fb) * Math.exp(-2 * b.thickness * b.absorption[i]))
    metalness = ma
    upper = w * fb
    lower = luminance(rgb(i => tr[i] * ((1 - ma) * fa + ma * ca[i])))
    r = Math.min(0.25, luminance(tr) * fa + upper)
    color = rgb(i => clamp((a.color[i] * tr[i] * through(fa)) / through(r)))
    metalColor = rgb(i => clamp(ca[i] * tr[i] + upper))
  }
  const root = Math.sqrt(r)
  const eta = (1 + root) / (1 - root)
  const q = lower + upper > floor ? upper / (lower + upper) : layer.kind === 'mix' ? w : 0
  const roughness = Math.sqrt((1 - q) * a.roughness ** 2 + q * layer.optical.roughness ** 2)
  return {
    color,
    metalColor,
    metalness,
    eta,
    roughness,
    ...((a.frame || layer.optical.frame) &&
      frame(
        a.frame,
        layer.optical.frame,
        layer.kind === 'mix' ? w : q,
        q,
        a.roughness,
        layer.optical.roughness,
      )),
  }
}

/** The CPU oracle performs the same approximation once per material sample.
 * Direction sweeps then evaluate only the requested number of GGX lobes. */
export function simplifyBsdfValues(stack: BsdfStackValues, count: number): BsdfStackValues {
  if (count === 0) return stack
  let base = stack.base
  for (let i = 0; i < count; i++) base = merge(base, stack.layers[i])
  return { base, layers: stack.layers.slice(count) }
}
