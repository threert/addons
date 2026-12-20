import { universalSpec } from '../../src/webgpu/materials/spec.ts'

export const materialSpec = (look, path) => (look.render ? look : universalSpec(look, path))
