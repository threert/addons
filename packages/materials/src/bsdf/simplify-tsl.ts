import { ConstNode, type Node } from 'three/webgpu'
import { float, mix, vec3, wgslFn } from 'three/tsl'
import type { Reflector, ScatteringStack } from './lighting.ts'
import type { BsdfLocalFrame } from './plan.ts'

type F = Node<'float'>
type V = Node<'vec3'>
type Frame = BsdfLocalFrame<V, F>
type Layer = ScatteringStack['layers'][number]
const flat: Frame = { normal: vec3(0, 0, 1), tangent: vec3(1, 0, 0), anisotropy: float(0) }
const floor = 1e-7
const sq = (x: F) => x.mul(x)
const luminance = (v: V) => v.dot(vec3(0.2126, 0.7152, 0.0722))
const constant = (n: F) => (n instanceof ConstNode && typeof n.value === 'number' ? n.value : undefined)
function f0(eta: F) {
  const value = constant(eta)
  return value === undefined ? sq(eta.sub(1).div(eta.add(1))) : float(((value - 1) / (value + 1)) ** 2)
}
const through = (r: F) => sq(r.oneMinus())
const metal = (s: Reflector) => s.metalColor ?? s.color
function power(s: Reflector, r: F) {
  const m = constant(s.metalness)
  return m === 0 ? r : m === 1 ? luminance(metal(s)) : mix(r, luminance(metal(s)), s.metalness)
}

// Scalar TSL selects can produce isolated if blocks. Using the WGSL
// intrinsic lets all outputs reuse one Beer term and one roughness fit per
// fragment, even when a layer is fused into a later layer.
const select1 = wgslFn<Node[]>(`
fn three_rt_fold_f32(test: bool, yes: f32, no: f32) -> f32 {
  return select(no, yes, test);
}`)
const select3 = wgslFn<Node[]>(`
fn three_rt_fold_vec3(test: bool, yes: vec3f, no: vec3f) -> vec3f {
  return select(no, yes, test);
}`)
const pick = (test: Node, yes: F, no: F) => select1(test, yes, no) as F
const pickRGB = (test: Node, yes: V, no: V) => select3(test, yes, no) as V
const unit = (v: V, fallback: V) => pickRGB(v.dot(v).greaterThan(1e-12), v, fallback).normalize()

function frame(a: Frame, b: Frame, t: F, weight: F, ra: F, rb: F) {
  const n = unit(mix(a.normal, b.normal, t), a.normal)
  const pole = pickRGB(n.y.abs().lessThan(0.99), vec3(0, 1, 0), vec3(1, 0, 0))
  const project = (v: V) => unit(v.sub(n.mul(n.dot(v))), pole.cross(n))
  const u = project(a.tangent),
    v = n.cross(u),
    upper = project(b.tangent)
  // Doubled-angle vector of an unoriented brush. Use its principal axis
  // directly, avoiding a half-angle branch cut and atan2 at zero length.
  const c = u.dot(upper),
    s = v.dot(upper)
  const aa = sq(ra.max(0.045)),
    ab = sq(rb.max(0.045))
  const da = weight.oneMinus().mul(aa.oneMinus()).mul(sq(a.anisotropy))
  const db = weight.mul(ab.oneMinus()).mul(sq(b.anisotropy))
  const x = da.add(db.mul(sq(c).sub(sq(s))))
  const y = db.mul(c).mul(s).mul(2)
  const magnitude = sq(x).add(sq(y)).sqrt()
  const alpha = mix(aa, ab, weight).add(da.add(db).sub(magnitude).mul(0.5)).saturate()
  const strength = magnitude.div(alpha.oneMinus().max(floor)).saturate().sqrt()
  const axial = u.mul(x.add(magnitude)).add(v.mul(y))
  const lateral = u.mul(y).add(v.mul(magnitude.sub(x)))
  const tangent = unit(pickRGB(x.greaterThanEqual(0), axial, lateral), u)
  return {
    normal: n,
    tangent,
    anisotropy: pick(magnitude.greaterThan(1e-6), strength, float(0)),
    roughness: alpha.sqrt(),
  }
}

/** Resolve before the per-light loop. The reduced stack has no auxiliary GGX
 * evaluations, DFG lookups or PMREM fetches for the merged boundaries. */
function merge(a: Reflector, layer: Layer): Reflector {
  const w = layer.coverage
  const ma = a.metalness,
    ca = metal(a),
    fa = f0(a.eta),
    fb = f0(layer.optical.eta)
  let metalness: F, color: V, metalColor: V, r: F
  let exactEta: F | undefined
  let lower: F, upper: F
  let inactive = w.equal(0)
  if (layer.kind === 'mix') {
    const b = layer.optical,
      mb = b.metalness,
      cb = metal(b)
    const m1 = constant(ma),
      m2 = constant(mb)
    if ((m1 === 1 && m2 === 0) || (m1 === 0 && m2 === 1)) {
      // Pure paint over pure metal (or the reverse) needs no fit: the area
      // of each material is the new metalness or its complement.
      metalness = m1 === 1 ? w.oneMinus() : w
      color = m1 === 1 ? b.color : a.color
      metalColor = m1 === 1 ? ca : cb
      exactEta = m1 === 1 ? b.eta : a.eta
      r = m1 === 1 ? fb : fa
    } else if (m1 === 1 && m2 === 1) {
      metalness = ma
      color = metalColor = mix(ca, cb, w)
      exactEta = a.eta
      r = fa
    } else {
      const da = ma.oneMinus().mul(w.oneMinus()),
        db = mb.oneMinus().mul(w)
      metalness = mix(ma, mb, w)
      // Match the normal-incidence diffuse return, accounting for both
      // interface traversals. Do not let copper tint an overlaid paint.
      const dielectrics = da.add(db)
      r = da.mul(fa).add(db.mul(fb)).div(dielectrics.max(floor))
      color = a.color
        .mul(da.mul(through(fa)))
        .add(b.color.mul(db.mul(through(fb))))
        .div(dielectrics.mul(through(r)).max(floor))
        .saturate()
      metalColor = mix(ca.mul(ma), cb.mul(mb), w).div(metalness.max(floor)).saturate()
    }
    lower = power(a, fa).mul(w.oneMinus())
    upper = power(b, fb).mul(w)
  } else {
    const b = layer.optical
    if (constant(b.eta) === undefined || constant(b.eta) === 1) {
      const clear = b.thickness.equal(0).or(b.absorption.dot(b.absorption).equal(0))
      inactive = inactive.or(fb.equal(0).and(clear))
    }
    // Normal-incidence Beer attenuation for two traversals. Keep the top
    // reflection separate from absorption even for an optically thick film.
    const tr = mix(vec3(1), b.absorption.mul(b.thickness.mul(-2)).exp().mul(through(fb)), w).toVar()
    metalness = ma
    upper = w.mul(fb)
    lower = luminance(tr.mul(mix(vec3(fa), ca, ma)))
    r = luminance(tr).mul(fa).add(upper).min(0.25)
    color = a.color
      .mul(tr)
      .mul(through(fa).div(through(r)))
      .saturate()
    metalColor = ca.mul(tr).add(upper).saturate()
  }
  const root = r.sqrt()
  const eta = exactEta ?? root.add(1).div(root.oneMinus())
  const total = lower.add(upper)
  const q = pick(total.greaterThan(floor), upper.div(total.max(floor)), layer.kind === 'mix' ? w : float(0))
  const roughness = mix(sq(a.roughness), sq(layer.optical.roughness), q).max(0).sqrt()
  const b = layer.kind === 'mix' ? layer.optical : undefined
  // Preserve both endpoints exactly. This matters when a zero mask spans
  // several fused coats and the normal-incidence fit would round-trip IOR.
  const scalar = (lo: F, value: F, hi?: F) =>
    pick(inactive, lo, hi && hi !== value ? pick(w.equal(1), hi, value) : value).toVar()
  const vector = (lo: V, value: V, hi?: V) =>
    pickRGB(inactive, lo, hi && hi !== value ? pickRGB(w.equal(1), hi, value) : value).toVar()
  const result: Reflector = {
    color: vector(a.color, color, b?.color),
    metalColor: vector(ca, metalColor, b && metal(b)),
    metalness: b ? (exactEta ? metalness : scalar(ma, metalness, b.metalness)) : ma,
    eta: scalar(a.eta, eta, b?.eta),
    roughness: scalar(a.roughness, roughness, b?.roughness),
  }
  if (!a.frame && !layer.optical.frame) return result
  const lo = a.frame ?? flat,
    hi = layer.optical.frame ?? flat
  const merged = frame(lo, hi, b ? w : q, q, a.roughness, layer.optical.roughness)
  return {
    ...result,
    roughness: scalar(a.roughness, merged.roughness, b?.roughness),
    frame: {
      normal: vector(lo.normal, merged.normal, b && hi.normal),
      tangent: vector(lo.tangent, merged.tangent, b && hi.tangent),
      anisotropy: scalar(lo.anisotropy, merged.anisotropy, b && hi.anisotropy),
    },
  }
}

export function simplifyBsdfNodes(stack: ScatteringStack, count: number): ScatteringStack {
  if (count === 0) return stack
  let base = stack.base
  for (let i = 0; i < count; i++) base = merge(base, stack.layers[i])
  return { base, layers: stack.layers.slice(count) }
}
