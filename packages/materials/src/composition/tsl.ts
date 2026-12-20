import type { Node } from 'three/webgpu'
import { cameraViewMatrix, negateOnBackSide, vec4 } from 'three/tsl'
import { blend, type Mask, type Surface, type SurfaceLayer } from '../layering.ts'
import type { CompositionPlan, Operand } from './types.ts'

type Scalar = Node<'float'>
type Vector = Node<'vec3'>

/** Normals in a document are world directions. Three blends in view space. */
export function viewNormal(direction: Vector, fallback: Vector) {
  const v = cameraViewMatrix.mul(vec4(direction, 0)).xyz
  const length = v.length()
  const normal = negateOnBackSide(v.div(length.max(1e-6)))
  return length.greaterThan(1e-6).select(normal, fallback)
}

export function buildLayers(plan: CompositionPlan, read: (operand: Operand) => Node) {
  return plan.layers.map(({ id, fields, mask, strength }) => {
    const weight: Mask =
      mask.value === 0 || strength.value === 0
        ? 0
        : typeof mask.value === 'number' && typeof strength.value === 'number'
          ? mask.value * strength.value
          : (read(mask) as Scalar).saturate().mul((read(strength) as Scalar).saturate())
    const values: SurfaceLayer = {}
    for (const [key, value] of Object.entries(fields)) {
      if (key !== 'opacity' && key !== 'normal' && key !== 'clearcoatNormal')
        Object.assign(values, { [key]: read(value) })
    }
    const normal = fields.normal && (read(fields.normal) as Vector)
    const coat = fields.clearcoatNormal && (read(fields.clearcoatNormal) as Vector)
    const opacity = fields.opacity && (read(fields.opacity) as Scalar).saturate()
    function apply(below: Surface) {
      const layer = { ...values }
      if (normal) layer.normal = viewNormal(normal, below.normal)
      if (coat) layer.clearcoatNormal = viewNormal(coat, below.clearcoatNormal)
      return blend(below, layer, weight)
    }
    return { id, opacity, weight, apply }
  })
}
