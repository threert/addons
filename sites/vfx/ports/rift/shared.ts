import * as T from 'three/webgpu'
import * as N from 'three/tsl'

export function shade(code: string, ...args: T.Node[]) {
  return N.wgslFn<T.Node[]>(code)(...args)
}

export class Layer {
  readonly root = new T.Group()
  readonly geometry = new Set<T.BufferGeometry>()
  readonly materials = new Set<T.NodeMaterial>()
  readonly textures = new Set<T.Texture>()
  readonly cleanups: (() => void)[] = []

  mesh(
    name: string,
    geo: T.BufferGeometry,
    order: number,
    fragment: T.Node,
    blending: T.Blending = T.AdditiveBlending,
  ) {
    const mat = new T.NodeMaterial()
    mat.name = 'Sky | ' + name
    mat.transparent = true
    mat.side = T.DoubleSide
    mat.forceSinglePass = true
    mat.blending = blending
    mat.fragmentNode = fragment
    mat.depthWrite = false
    mat.fog = false
    const mesh = new T.Mesh(geo, mat)
    mesh.name = mat.name
    mesh.frustumCulled = false
    mesh.renderOrder = order
    this.root.add(mesh)
    this.geometry.add(geo)
    this.materials.add(mat)
    return mesh
  }

  dispose() {
    this.root.removeFromParent()
    this.root.clear()
    for (const cleanup of this.cleanups) cleanup()
    this.cleanups.length = 0
    this.geometry.forEach(g => g.dispose())
    this.materials.forEach(m => m.dispose())
    this.textures.forEach(t => t.dispose())
    this.geometry.clear()
    this.materials.clear()
    this.textures.clear()
  }
}

export async function streams() {
  const response = await fetch('fx/rift/sky.bin')
  if (!response.ok) throw new Error('Rift mesh ' + response.status)
  const payload = await response.arrayBuffer()
  // Some static hosts transparently decode a precompressed asset.
  const bytes =
    new Uint8Array(payload)[0] === 31
      ? await new Response(
          new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip')),
        ).arrayBuffer()
      : payload
  let offset = 0
  const geometry = (channels: Record<string, number>) => {
    const header = new Uint32Array(bytes, offset, 2)
    const count = header[0]!,
      indices = header[1]!
    const geo = new T.BufferGeometry()
    offset += 8
    for (const [name, n] of Object.entries(channels)) {
      const data = new Float32Array(bytes, offset, n * count)
      offset += data.byteLength
      if (name.startsWith('_')) continue
      const attr = new Float32Array(n * count)
      for (let i = 0; i < n; i++) for (let j = 0; j < count; j++) attr[j * n + i] = data[i * count + j]!
      geo.setAttribute(name, new T.BufferAttribute(attr, n))
    }
    if (indices) {
      geo.setIndex(new T.BufferAttribute(new Uint32Array(bytes.slice(offset, offset + indices * 4)), 1))
      offset += indices * 4
    }
    return geo
  }
  const shards = geometry({ position: 3, face: 3, metal: 4, center: 4, spins: 4 })
  const cracks = geometry({ position: 3, _axis: 3, ribbon: 2, branch: 4 })
  if (offset !== bytes.byteLength) throw new Error('Unexpected rift vertex layout')
  return { shards, cracks }
}

export function quads(count: number, reverse = false) {
  const index = count > 16383 ? new Uint32Array(count * 6) : new Uint16Array(count * 6)
  const order = reverse ? [0, 1, 2, 2, 1, 3] : [0, 1, 2, 0, 2, 3]
  for (let j = 0; j < count; j++) for (let i = 0; i < 6; i++) index[j * 6 + i] = j * 4 + order[i]!
  return new T.BufferAttribute(index, 1)
}
