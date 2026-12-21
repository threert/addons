import { bool, float, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { OpticalMedium } from './controls.ts'

type F = Node<'float'>
type V = Node<'vec3'>

function boundary(from: F, incoming: F, to: F, outgoing: F) {
  const ratio = (a: F, b: F) => {
    const x = a.sub(b).div(a.add(b).max(1e-7))
    return x.mul(x)
  }
  const s = ratio(from.mul(incoming), to.mul(outgoing))
  const p = ratio(to.mul(incoming), from.mul(outgoing))
  return from.equal(to).select(float(1), s.add(p).mul(0.5).oneMinus().saturate())
}

/** View-space ray offset in meters. All regions share a plane normal.
 * TSL evaluates both arms of a select, so even discarded paths must stay finite. */
export function traceMediaNodes(
  layers: readonly OpticalMedium<F, V>[],
  normal: V,
  view: V,
  mu: F,
  substrateIor: F,
  scatter: boolean,
) {
  const cosine2 = mu.mul(mu)
  const tangent = normal.mul(mu).sub(view)
  let index = substrateIor
  let cosine = index.mul(index).sub(1).add(cosine2).max(0).sqrt().div(index)
  let offset: V = vec3(0)
  let direct: V = vec3(1)
  let total: V = direct
  let visible: Node<'bool'> = bool(true)
  for (const { ior, thicknessMm, absorption, scattering, forward } of layers) {
    const active = thicknessMm.greaterThan(0)
    const radial = ior.mul(ior).sub(1).add(cosine2)
    const passes = radial.greaterThan(0)
    const outgoing = radial.max(0).sqrt().div(ior)
    const transmission = boundary(index, cosine, ior, outgoing)
    const filter = active.select(passes.select(transmission, float(0)), float(1))
    visible = visible.and(active.not().or(passes))
    const distance = visible.select(thicknessMm.div(outgoing.max(1e-5)), float(0))
    const direction = tangent.div(ior).sub(normal.mul(outgoing))
    offset = offset.add(direction.mul(distance.mul(0.001)))
    const survival = absorption.mul(distance.negate()).exp().mul(filter)
    direct = direct.mul(survival)
    if (scatter) total = total.mul(survival)
    if (scattering) {
      const depth = scattering.mul(distance.negate())
      direct = direct.mul(depth.exp())
      if (scatter) total = total.mul(depth.mul(forward.oneMinus()).exp())
    }
    index = active.select(ior, index)
    cosine = active.select(outgoing, cosine)
  }
  return { offset, direct, scattered: scatter ? total.sub(direct).max(0) : undefined }
}
