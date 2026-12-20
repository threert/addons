import * as T from 'three/webgpu'
import { check } from '../error.ts'
import type { WorldPose } from '../spatial/types.ts'

/** Sample an object or bone after the host has applied its animation pose.
 * Return detached tuples so the player can retain them through a frozen tail. */
export function threeBinding(object: T.Object3D): () => WorldPose {
  check(object?.isObject3D, '/binding', 'expected an Object3D or Bone')
  const position = new T.Vector3(),
    rotation = new T.Quaternion(),
    scale = new T.Vector3()
  const chain: T.Object3D[] = []
  return () => {
    // Refresh the chain root first, including ancestors with manual local
    // matrices. A manually authored matrixWorld already defines its own root.
    chain.length = 0
    for (let node: T.Object3D | null = object; node; node = node.parent) {
      chain.push(node)
      if (!node.matrixWorldAutoUpdate) break
    }
    while (chain.length) chain.pop()!.updateWorldMatrix(false, false, true)
    const m = object.matrixWorld,
      e = m.elements
    m.decompose(position, rotation, scale)
    rotation.normalize()
    // Under nonuniform parent scale a rotated bone can have world shear.
    // Preserve the linear columns for exact local offsets, including zero scale.
    if (m.determinantAffine() === 0) {
      scale.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]))
    }
    return {
      position: position.toArray(),
      rotation: rotation.toArray(),
      scale: scale.toArray(),
      basis: [
        [e[0], e[1], e[2]],
        [e[4], e[5], e[6]],
        [e[8], e[9], e[10]],
      ],
    }
  }
}
