import { Mesh, MeshBasicMaterial, RingGeometry } from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

const duration = 0.8
export default defineEffect({
  duration,
  create() {
    const geometry = new RingGeometry(0.92, 1, 96)
    const material = new MeshBasicMaterial({ color: 0xffac62, transparent: true, depthWrite: false })
    const object = new Mesh(geometry, material)
    return {
      object,
      update({ time }) {
        const u = time / duration
        object.scale.setScalar(0.3 + 2.7 * (1 - (1 - u) ** 3))
        material.opacity = (1 - u) ** 2
      },
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  },
})
