import type { MaterialRenderState } from './material-contract.generated.ts'
import { checkRenderState } from './render-check.generated.ts'
import { fail } from './error.ts'

/** Validate a complete draw state without loading Three.js on the CPU. */
export function validateRenderState(value: unknown, path = '/render'): asserts value is MaterialRenderState {
  checkRenderState(value, path, fail)
}
