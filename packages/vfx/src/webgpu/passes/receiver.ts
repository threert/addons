import type * as T from 'three/webgpu'
import { cameraWorldMatrix, screenSize, screenUV, texture, vec2, vec4 } from 'three/tsl'
import { viewOf } from '../material-view.ts'
import { eyePosition } from './surfaces.ts'

/** Device depth is affine over each projected triangle. Extrapolate two
 * neighbours back to the centre to find the continuing face, even at
 * a shared edge where the two surfaces meet at almost identical depth. */
export function receiver(source: T.RenderTarget) {
  const at = (q: T.Node<'vec2'>) => {
    const raw = texture(source.depthTexture!, q).r
    return { raw, eye: eyePosition(q, raw) }
  }
  const { raw, eye } = at(screenUV)
  const position = cameraWorldMatrix.mul(vec4(eye, 1)).xyz
  const view = viewOf(position)
  function tangent(x: number, y: number) {
    const step = vec2(x, y).div(screenSize)
    const a = at(screenUV.add(step)),
      b = at(screenUV.sub(step))
    const da = a.eye.sub(eye),
      db = eye.sub(b.eye)
    const edge = x ? 'x' : 'y'
    const forward = a.raw.lessThan(1).and(screenUV.add(step)[edge].lessThan(1))
    const backward = b.raw.lessThan(1).and(screenUV.sub(step)[edge].greaterThanEqual(0))
    function error(first: T.Node<'float'>, direction: number) {
      const q = screenUV.add(step.mul(direction * 2))
      const next = at(q).raw
      const valid = q[edge].greaterThanEqual(0).and(q[edge].lessThan(1)).and(next.lessThan(1))
      const estimate = first.mul(2).sub(next).sub(raw).abs()
      return valid.select(estimate, first.sub(raw).abs())
    }
    const choose = forward.and(backward.not().or(error(a.raw, 1).lessThanEqual(error(b.raw, -1))))
    return choose.select(da, db).mul(forward.or(backward).select(1, 0))
  }
  const area = tangent(0, 1).cross(tangent(1, 0))
  const axis = cameraWorldMatrix.mul(vec4(area, 0)).xyz
  const unit = axis.div(axis.length().max(1e-20))
  const normal = unit.dot(view).lessThan(0).select(unit.negate(), unit)
  return { raw, eye, position, normal, view }
}
