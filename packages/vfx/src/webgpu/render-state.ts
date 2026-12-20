import type { NodeMaterial } from 'three/webgpu'
import type { MaterialRenderState } from '../material-contract.generated.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import { validateRenderState } from '../render-state.ts'

/** Apply a validated state to this draw. The mesh owner sets renderOrder from render.queue. */
export function applyRenderState<M extends NodeMaterial>(material: M, render: MaterialRenderState): M {
  validateRenderState(render)
  return writeRenderState(material, render)
}
