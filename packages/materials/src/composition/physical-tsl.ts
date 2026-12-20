import { type MeshPhysicalNodeMaterial, NoColorSpace, type Node, type NodeBuilder } from 'three/webgpu'
import {
  float,
  materialAnisotropy,
  materialAttenuationColor,
  materialAttenuationDistance,
  materialDispersion,
  anisotropyB,
  anisotropyT,
  bitangentView,
  materialIOR,
  materialThickness,
  materialTransmission,
  mix,
  normalView,
  tangentView,
  vec2,
  vec3,
} from 'three/tsl'
import { installThin, ThinSurfaceMaterial, type ThinChannels } from './thin-tsl.ts'

type Scalar = Node<'float'>
export interface PhysicalChannels extends ThinChannels {
  readonly transmission: Scalar
  readonly thickness: Scalar
  readonly attenuationColor: Node<'vec3'>
  readonly attenuationDistance: Scalar
  readonly ior: Scalar
  readonly dispersion: Scalar
  readonly anisotropy: Scalar
  readonly anisotropyRotation: Scalar
}
export const disabled = float(0)

/** Three's derivative frame preserves UV stretch. GGX requires an orthonormal
 * frame to match isotropic lighting when a live brush strength reaches zero.
 * Retain native frames on hosts that already use glTF anisotropy. */
export class PhysicalSurfaceMaterial extends ThinSurfaceMaterial {
  override setupVariants(builder: NodeBuilder) {
    super.setupVariants(builder)
    if (!this.anisotropyNode || this.anisotropy > 0) return
    if (!builder.geometry.hasAttribute('tangent') && !builder.geometry.hasAttribute('uv')) {
      throw new TypeError('Anisotropy requires UV0 or vertex tangents')
    }
    const n = normalView.normalize()
    const tangent = tangentView.sub(n.mul(n.dot(tangentView)))
    const other = n.y
      .abs()
      .lessThan(0.99)
      .select(vec3(0, 1, 0), vec3(0, 0, 1))
    const t = tangent.dot(tangent).greaterThan(1e-12).select(tangent, other.cross(n)).normalize()
    const cross = n.cross(t)
    // @types/three r187 leaves the bitangent as an untyped MathNode.
    const hand = cross
      .dot(bitangentView as unknown as Node<'vec3'>)
      .lessThan(0)
      .select(-1, 1)
    const b = cross.mul(hand)
    const packed = this.anisotropyNode as Node<'vec2'>
    const axis = packed.dot(packed).greaterThan(1e-12).select(packed, vec2(1, 0)).normalize()
    anisotropyT.assign(t.mul(axis.x).add(b.mul(axis.y)))
    anisotropyB.assign(n.cross(anisotropyT))
  }
}

/** The native anisotropy vector loses the brush direction when the host
 * strength or the B channel is zero. Read RG independently so that adding
 * strength still follows the underlying grain. Share Three's texture node
 * and UV transform with materialAnisotropy. r187 omits these two methods
 * from its MaterialNode declarations. */
function brushAngle(host?: MeshPhysicalNodeMaterial) {
  if (!host) return disabled
  const reference = materialAnisotropy as typeof materialAnisotropy & {
    getFloat(name: 'anisotropyRotation'): Scalar
    getTexture(name: 'anisotropy'): Node<'vec4'>
  }
  const rotation = reference.getFloat('anisotropyRotation')
  if (!host.anisotropyMap) return rotation
  const rg = reference.getTexture('anisotropy').rg.mul(2).sub(1)
  // atan2(0, 0) is indeterminate for a neutral direction texel.
  const x = rg.dot(rg).greaterThan(1e-12).select(rg.x, 1)
  return rotation.add(rg.y.atan(x))
}

/** Keep the host's maps and UV transforms. Three multiplies R by transmission,
 * G by thickness, and the normalized rotated RG direction by B and strength. */
export function physicalChannels(host?: MeshPhysicalNodeMaterial): PhysicalChannels {
  const direction = host?.anisotropy ? materialAnisotropy : undefined
  const strength = direction ? direction.length() : disabled
  return {
    thinTransmission: disabled,
    thinMask: float(1),
    thinColor: vec3(1),
    thinThickness: float(1),
    transmission: host?.transmission ? materialTransmission : disabled,
    thickness: materialThickness,
    attenuationColor: materialAttenuationColor,
    // Never feed Infinity to mix, including when the layer weight is zero.
    attenuationDistance: Number.isFinite(host?.attenuationDistance) ? materialAttenuationDistance : disabled,
    ior: materialIOR,
    dispersion: host?.dispersion ? materialDispersion : disabled,
    anisotropy: strength,
    anisotropyRotation: brushAngle(host),
  }
}

// r187 interprets distance zero as an infinite mean free path. Interpolating
// reciprocal distance keeps the absorption coefficient finite through zero.
function inverseDistance(d: Scalar) {
  return d.greaterThan(0).select(float(1).div(d.max(1e-20)), 0)
}
export function mixScalar(field: string, below: Scalar, above: Scalar, weight: Scalar) {
  if (field === 'attenuationDistance') {
    const d = inverseDistance(mix(inverseDistance(below), inverseDistance(above), weight))
    return weight.equal(0).select(below, weight.equal(1).select(above, d))
  }
  if (field === 'anisotropyRotation') {
    // A brush axis has period pi. Cross the seam by the shorter arc.
    const delta = above.sub(below)
    const arc = delta.sub(delta.div(Math.PI).add(0.5).floor().mul(Math.PI))
    return below.add(arc.mul(weight))
  }
  return mix(below, above, weight)
}

export function installPhysical(
  material: MeshPhysicalNodeMaterial,
  base: PhysicalChannels,
  out: PhysicalChannels,
) {
  if (material instanceof ThinSurfaceMaterial) installThin(material, out, disabled)
  material.iorNode = out.ior === base.ior ? null : out.ior
  material.transmissionNode = out.transmission === base.transmission ? null : out.transmission
  const transmitting = material.useTransmission
  material.thicknessNode = transmitting && out.thickness !== base.thickness ? out.thickness : null
  // Avoid log(0) * 0 for an absorbing channel on a thin sheet.
  material.attenuationColorNode =
    transmitting && out.attenuationColor !== base.attenuationColor ? out.attenuationColor.max(1e-6) : null
  material.attenuationDistanceNode =
    transmitting && out.attenuationDistance !== base.attenuationDistance ? out.attenuationDistance : null
  material.dispersionNode = transmitting && out.dispersion !== base.dispersion ? out.dispersion : null
  const changed = out.anisotropy !== base.anisotropy || out.anisotropyRotation !== base.anisotropyRotation
  material.anisotropyNode = null
  if (changed && (material.anisotropy > 0 || out.anisotropy !== disabled)) {
    const direction = vec2(out.anisotropyRotation.cos(), out.anisotropyRotation.sin()).mul(out.anisotropy)
    // An atan2 -> sin/cos round trip perturbs the original texture direction.
    // A zero-coverage texel should use the native vector bit for bit.
    material.anisotropyNode =
      material.anisotropy > 0
        ? out.anisotropy
            .equal(base.anisotropy)
            .and(out.anisotropyRotation.equal(base.anisotropyRotation))
            .select(materialAnisotropy, direction)
        : direction
  }

  // A data map fed into an optical layer must not undergo a gamma transfer.
  for (const key of ['transmissionMap', 'thicknessMap', 'anisotropyMap'] as const) {
    const active =
      key === 'anisotropyMap' ? material.anisotropyNode : material.transmissionNode || material.thicknessNode
    const map = material[key]
    if (active && map && map.colorSpace !== NoColorSpace)
      throw new TypeError(key + ' requires a NoColorSpace texture')
  }
}
