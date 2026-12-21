import type { Mesh } from 'three/webgpu'
import { defineMotion } from '../../src/webgpu/motion/index.ts'

export function bind(mesh: Mesh) {
  const definition = defineMotion({
    simulate: {
      create: ({ index }) => ({ x: index, v: 0 }),
      step(s, { dt, params }) {
        s.v += params.speed * dt
        s.x += dt * s.v
      },
    },
    sample({ alpha }, target, state) {
      target.position.set(state.x, alpha, 0)
    },
  })
  return definition.bind(mesh, { params: { speed: 1 } })
}
