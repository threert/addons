import * as T from 'three/webgpu'
import type { Host } from '../../stage/cast.ts'

export async function seal(h: Host) {
  const actor = h.scene?.getObjectByName('Nyx')
  if (!(actor instanceof T.SkinnedMesh) || actor.geometry.getAttribute('position').count !== 35313) return
  const response = await fetch('fx/court/Seal.bin')
  if (!response.ok) throw Error('Court seal ' + response.status)
  const rows = new Float32Array(await response.arrayBuffer())
  const rest = actor.geometry
  const shape = rest.clone()
  const attrs = ['position', 'normal', 'tangent'].map((name, stream) => {
    const attr = shape.getAttribute(name) as T.BufferAttribute
    attr.setUsage(T.DynamicDrawUsage)
    return { attr, base: rest.getAttribute(name).array, offset: 3 * stream }
  })
  let last = 0
  actor.geometry = shape
  function draw(t: number) {
    const weight = 3 * T.MathUtils.smoothstep(t, 0.24, 0.75) * (1 - T.MathUtils.smoothstep(t, 6.58, 6.97))
    if (weight === last) return
    const frame = Math.min(2, Math.floor(weight))
    const u = weight - frame
    for (const { attr, base, offset } of attrs) {
      for (let i = 0; i < rows.length; i += 28) {
        const vertex = rows[i] * attr.itemSize
        for (let j = 0; j < 3; j++) {
          const k = i + 1 + 9 * frame + offset + j
          const a = frame === 0 ? 0 : rows[k - 9]
          attr.array[vertex + j] = base[vertex + j] + a + (rows[k] - a) * u
        }
      }
      attr.needsUpdate = true
    }
    last = weight
  }
  function dispose() {
    if (actor && actor instanceof T.SkinnedMesh && actor.geometry === shape) actor.geometry = rest
    shape.dispose()
  }
  return { draw, dispose }
}
