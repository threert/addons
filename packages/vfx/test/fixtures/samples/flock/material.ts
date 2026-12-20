import * as T from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { blendStates, materialRenderState } from '../../../../src/index.ts'
import type { MaterialProgram } from '../../../../src/webgpu/program.ts'

/** A small, texture-free point. The steering pass supplies tint and density. */
export const flockInk: MaterialProgram = {
  spec: {
    id: 'FlockInk',
    family: 'Flock',
    variant: 'disc',
    ports: [],
    parameters: {},
    requirements: { outputs: ['sprite'], semantics: ['tint', 'spriteUV'], attributes: ['position', 'uv'] },
    render: materialRenderState({
      queue: 3000,
      blend: blendStates.straight,
      coverage: 'alpha',
      depthWrite: false,
    }),
  },
  create({ uv, tint }) {
    const material = new T.MeshBasicNodeMaterial()
    material.toneMapped = false
    const p = uv.mul(2).sub(1)
    const alpha = float(1).sub(p.dot(p)).mul(2).saturate().mul(tint.w)
    material.fragmentNode = vec4(tint.xyz, alpha)
    return material
  },
}
