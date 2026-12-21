import * as T from 'three/webgpu'

export type V = T.Vector3
export const V3 = T.Vector3
export const Y = new V3(0, 1, 0)
export const radians = Math.PI / 180
export const sat = (x: number) => Math.min(1, Math.max(0, x))
export function ease(t: number) {
  t = sat(t)
  return t * t * (3 - 2 * t)
}
export const brake = (t: number) => 1 - (1 - sat(t)) ** 3
export const lerp = (x: number, y: number, u: number) => x + (y - x) * u
export function frame(x: V, y: V, z: V, f: V, u: V = Y) {
  z.copy(f).normalize()
  x.crossVectors(z, u).normalize()
  y.crossVectors(x, z).normalize()
}
export function turnY(d: V, a: number, out: V) {
  const c = Math.cos(a),
    s = Math.sin(a)
  return out.set(c * d.x - s * d.z, d.y, c * d.z + s * d.x)
}

export function rotation(out: T.Quaternion, x: number, y: number, z: number) {
  return out.setFromEuler(spin.set(-x * radians, -y * radians, z * radians, 'YXZ'))
}
const spin = new T.Euler()

// Premultiplied values still include emitted light where coverage is zero.
export function surface(name: string) {
  const m = new T.MeshBasicNodeMaterial()
  m.name = 'Sword | ' + name
  m.fog = false
  m.transparent = true
  m.toneMapped = false
  m.depthWrite = false
  m.side = T.DoubleSide
  m.forceSinglePass = true
  m.blending = T.CustomBlending
  m.blendSrc = T.OneFactor
  m.blendDst = T.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = T.ZeroFactor
  m.blendDstAlpha = T.OneFactor
  return m
}

export async function map(name: string, srgb = true) {
  const t = await new T.TextureLoader().loadAsync('fx/sword/' + name)
  t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace
  t.anisotropy = 4
  return t
}

// Attribute pair per vertex. One indexed draw for every sorted patch in the stream.
export class Stream {
  readonly mesh: T.Mesh<T.BufferGeometry, T.MeshBasicNodeMaterial>
  readonly data: Float32Array
  private vertices: T.InterleavedBuffer
  private index: T.BufferAttribute
  private triangles: Uint16Array
  private sorted: Uint16Array
  private patches: { first: number; end: number; z: number }[] = []
  count = 0
  private nt = 0
  private start = 0
  private n = 0
  constructor(mat: T.MeshBasicNodeMaterial, order: number, max: number) {
    const geo = new T.BufferGeometry()
    this.data = new Float32Array(max * 11)
    this.vertices = new T.InterleavedBuffer(this.data, 11).setUsage(T.DynamicDrawUsage)
    this.triangles = new Uint16Array(max * 6)
    this.sorted = new Uint16Array(max * 6)
    this.index = new T.BufferAttribute(this.sorted, 1).setUsage(T.DynamicDrawUsage)
    geo.setAttribute('position', new T.InterleavedBufferAttribute(this.vertices, 3, 0))
    geo.setAttribute('sUV', new T.InterleavedBufferAttribute(this.vertices, 4, 3))
    geo.setAttribute('sLit', new T.InterleavedBufferAttribute(this.vertices, 4, 7))
    geo.setIndex(this.index)
    this.mesh = new T.Mesh(geo, mat)
    this.mesh.name = mat.name
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = order
  }
  add(p: V, u: number, v: number, z: number, w: number, r: number, g: number, b: number, a: number) {
    const d = this.data
    let i = 11 * this.count++
    d[i++] = p.x
    d[i++] = p.y
    d[i++] = p.z
    d[i++] = u
    d[i++] = v
    d[i++] = z
    d[i++] = w
    d[i++] = r
    d[i++] = g
    d[i++] = b
    d[i] = a
  }
  triangle(a: number, b: number, c: number) {
    const d = this.triangles
    d[this.nt++] = a
    d[this.nt++] = b
    d[this.nt++] = c
  }
  grid(first: number, rows: number, cols: number) {
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const a = first + j * (cols + 1) + i,
          b = a + cols + 1
        this.triangle(a, a + 1, b)
        this.triangle(b, a + 1, b + 1)
      }
  }
  patch(z: number) {
    let k = this.n++
    const rec = this.patches[k] ?? { z, first: 0, end: 0 }
    rec.z = z
    rec.first = this.start
    rec.end = this.nt
    while (k > 0 && this.patches[k - 1].z < z) {
      this.patches[k] = this.patches[k - 1]
      k--
    }
    this.patches[k] = rec
    this.start = this.nt
  }
  flush() {
    if (this.nt > this.sorted.length || this.count * 11 > this.data.length)
      throw Error(this.mesh.name + ' capacity exceeded')
    this.mesh.visible = this.nt !== 0
    this.mesh.geometry.setDrawRange(0, this.nt)
    if (this.n) {
      let k = 0
      for (let i = 0; i < this.n; i++) {
        const p = this.patches[i]
        for (let j = p.first; j < p.end; j++) this.sorted[k++] = this.triangles[j]
      }
      if (k !== this.nt) throw Error('Incomplete sword patch')
    } else this.sorted.set(this.triangles.subarray(0, this.nt))
    if (this.nt) {
      this.vertices.clearUpdateRanges()
      this.vertices.addUpdateRange(0, this.count * 11)
      this.vertices.needsUpdate = true
      this.index.clearUpdateRanges()
      this.index.addUpdateRange(0, this.nt)
      this.index.needsUpdate = true
    }
    this.n = this.start = this.nt = this.count = 0
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
