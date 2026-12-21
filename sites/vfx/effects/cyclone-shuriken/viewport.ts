import * as T from 'three/webgpu'
import { cameraNear, cameraFar, perspectiveDepthToViewZ, screenUV } from 'three/tsl'

// Three clones viewport textures once per render target. Track the copies for
// both the main buffer and the water reflection to release them on skill swap.
export function managedMap<M extends T.Texture>(map: M) {
  const copies = new Set<M>([map])
  const clone = map.clone.bind(map)
  map.clone = () => {
    const copy = clone()
    copies.add(copy)
    return copy
  }
  return {
    map,
    dispose() {
      for (const m of copies) m.dispose()
      copies.clear()
    },
  }
}
export function depthTexture() {
  const depth = managedMap(new T.DepthTexture(1, 1))
  const texture = new T.ViewportDepthTextureNode(screenUV, null, depth.map)
  const distance = perspectiveDepthToViewZ(texture.r, cameraNear, cameraFar).negate()
  return { distance, dispose: depth.dispose }
}
