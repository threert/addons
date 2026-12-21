import * as T from 'three/webgpu'
import { silverMaterial, steelMaterial } from './shaders.ts'
import type { Clock } from './shaders.ts'

type V = T.Vector3

// All additive quads, curved ribbons and water walls use the same vertex layout.
// Only the range containing this frame's triangles is submitted to WebGPU.
export class Batch {
  readonly mesh: T.Mesh<T.BufferGeometry, T.MeshBasicNodeMaterial>
  private readonly vertices: T.InterleavedBuffer
  private readonly indices: T.BufferAttribute
  private readonly data: Float32Array
  private readonly ids: Uint16Array
  count = 0
  private indexCount = 0

  constructor(label: string, order: number, capacity: number, mat: T.MeshBasicNodeMaterial) {
    const geometry = new T.BufferGeometry()
    this.data = new Float32Array(capacity * 11)
    this.ids = new Uint16Array(capacity * 6)
    this.vertices = new T.InterleavedBuffer(this.data, 11).setUsage(T.DynamicDrawUsage)
    this.indices = new T.BufferAttribute(this.ids, 1).setUsage(T.DynamicDrawUsage)
    geometry.setAttribute('position', new T.InterleavedBufferAttribute(this.vertices, 3, 0))
    geometry.setAttribute('courtUv', new T.InterleavedBufferAttribute(this.vertices, 4, 3))
    geometry.setAttribute('courtFx', new T.InterleavedBufferAttribute(this.vertices, 4, 7))
    geometry.setIndex(this.indices)
    this.mesh = new T.Mesh(geometry, mat)
    this.mesh.name = 'Court | ' + label
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = order
  }

  vertex(x: number, y: number, z: number, u: number, v: number, kind: number, seed: number, c: V, a: number) {
    const d = this.data
    let k = this.count++ * 11
    d[k++] = x
    d[k++] = y
    d[k++] = z
    d[k++] = u
    d[k++] = v
    d[k++] = kind
    d[k++] = seed
    d[k++] = c.x
    d[k++] = c.y
    d[k++] = c.z
    d[k] = a
  }

  face(a: number, b: number, c: number, d: number) {
    const ids = this.ids
    let k = this.indexCount
    ids[k++] = a
    ids[k++] = b
    ids[k++] = c
    ids[k++] = a
    ids[k++] = c
    ids[k++] = d
    this.indexCount = k
  }

  quad(p: V, x: V, y: V, kind: number, c: V, a: number, seed = 0) {
    if (a < 0.0001) return
    const n = this.count
    this.vertex(p.x - x.x - y.x, p.y - x.y - y.y, p.z - x.z - y.z, -1, -1, kind, seed, c, a)
    this.vertex(p.x + x.x - y.x, p.y + x.y - y.y, p.z + x.z - y.z, 1, -1, kind, seed, c, a)
    this.vertex(p.x + x.x + y.x, p.y + x.y + y.y, p.z + x.z + y.z, 1, 1, kind, seed, c, a)
    this.vertex(p.x - x.x + y.x, p.y - x.y + y.y, p.z - x.z + y.z, -1, 1, kind, seed, c, a)
    this.face(n, n + 1, n + 2, n + 3)
  }

  upload() {
    this.mesh.visible = this.indexCount !== 0
    this.mesh.geometry.setDrawRange(0, this.indexCount)
    if (!this.mesh.visible) return
    if (this.count * 11 > this.data.length || this.indexCount > this.ids.length)
      throw Error('Court batch overflow')
    this.vertices.clearUpdateRanges()
    this.vertices.addUpdateRange(0, this.count * 11)
    this.vertices.needsUpdate = true
    this.indices.clearUpdateRanges()
    this.indices.addUpdateRange(0, this.indexCount)
    this.indices.needsUpdate = true
    this.count = 0
    this.indexCount = 0
  }
  dispose() {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.removeFromParent()
  }
}

function shape(ornate: boolean) {
  const pos: number[] = [],
    tex: number[] = [],
    idx: number[] = []
  function row(part: number, y: number, w: number, z: number, join = true, wing = 0) {
    const n = pos.length / 3
    for (let j = 0; j < 4; j++) {
      const a = j === 0 ? 1 : j === 2 ? -1 : 0
      const b = j === 1 ? 1 : j === 3 ? -1 : 0
      const h = wing === 0 ? y : y - Math.sign(wing) * a * w
      pos.push(wing === 0 ? w * a : wing, h, -z * b)
      tex.push(a, h, part, a * Math.min(1, h / 0.088))
      if (!join) continue
      const i = n + j,
        k = n + ((j + 1) % 4)
      idx.push(i - 4, k, i, i - 4, k - 4, k)
    }
  }
  function gem(part: number, y: number, w: number, z: number, h: number) {
    row(part, y - h, 0, 0, false)
    row(part, y, w, z)
    row(part, y + h, 0, 0)
  }
  row(0, 0, 0, 0, false)
  row(0, 0.088, 0.017, 0.0074)
  if (ornate) {
    row(0, 0.57, 0.022, 0.0085)
    row(0, 0.631, 0.0195, 0.008)
  }
  row(0, 0.685, 0.025, 0.009)
  row(0, 0.724, 0.018, 0.008)
  row(1, 0.71, 0.014, 0.012, false)
  row(1, 0.94, 0.01, 0.01)
  gem(2, 0.716, 0.055, 0.017, 0.057)
  gem(3, 0.712, 0.019, 0.023, 0.034)
  for (const sign of [-1, 1]) {
    row(2, 0.714, 0.017, 0.008, false, 0.019 * sign)
    if (ornate) row(2, 0.711, 0.011, 0.007, true, 0.041 * sign)
    row(2, 0.696, 0.01, 0.006, true, 0.06 * sign)
    if (ornate) row(2, 0.684, 0.005, 0.003, true, 0.071 * sign)
    row(2, 0.662, 0, 0, true, 0.078 * sign)
    if (!ornate) continue
    row(2, 0.72, 0.009, 0.007, false, 0.022 * sign)
    row(2, 0.73, 0.003, 0.004, true, 0.049 * sign)
    row(2, 0.719, 0, 0, true, 0.065 * sign)
    row(3, 0.645, 0.012, 0.002, false, 0.026 * sign)
    row(3, 0.641, 0.022, 0.004, true, 0.03 * sign)
    row(3, 0.632, 0, 0, true, 0.035 * sign)
  }
  if (ornate) {
    gem(2, 0.77, 0.021, 0.017, 0.016)
    gem(2, 0.904, 0.014, 0.014, 0.012)
    gem(2, 0.939, 0.025, 0.018, 0.024)
  }
  gem(3, 0.953, 0.017, 0.014, 0.047)
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('courtUv', new T.Float32BufferAttribute(tex, 4))
  geometry.setIndex(idx)
  return geometry
}

export class Swords {
  readonly mesh: T.InstancedMesh<T.BufferGeometry, T.MeshBasicNodeMaterial>
  private readonly fx: T.InstancedBufferAttribute
  private readonly basis = new T.Matrix4()
  private count = 0

  constructor(t: Clock, ornate: boolean, guardCount = 9) {
    // During launch the orbiting guards and the low rank can overlap.
    const capacity = ornate ? 26 + guardCount : 430
    const geometry = shape(ornate)
    this.fx = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
    this.fx.setUsage(T.DynamicDrawUsage)
    geometry.setAttribute('courtFx', this.fx)
    const mesh = (this.mesh = new T.InstancedMesh(geometry, steelMaterial(t), capacity))
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.renderOrder = ornate ? 119.1 : 119
    mesh.name = ornate ? 'Court | guards' : 'Court | sky ranks'
  }
  add(tip: V, x: V, y: V, z: V, alpha: number, power: number, decay: number, seed: number) {
    this.basis.makeBasis(x, y, z).setPosition(tip)
    this.mesh.setMatrixAt(this.count, this.basis)
    this.fx.setXYZW(this.count++, alpha, power, decay, seed)
  }
  upload() {
    this.mesh.visible = this.count > 0
    this.mesh.count = this.count
    this.fx.needsUpdate = true
    this.mesh.instanceMatrix.needsUpdate = true
    this.count = 0
  }
  dispose() {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
    this.mesh.removeFromParent()
  }
}

export async function loadRime() {
  const dir = 'fx/court/'
  const loader = new T.TextureLoader()
  const [data, ice, bump, polish] = await Promise.all([
    fetch(dir + 'Rime.bin').then(res => {
      if (!res.ok) throw Error('Court Rime mesh ' + res.status)
      return res.arrayBuffer()
    }),
    loader.loadAsync(dir + 'Ice.png'),
    loader.loadAsync(dir + 'Bump.png'),
    loader.loadAsync(dir + 'Polish.png'),
  ])
  const [nv, ni] = new Uint32Array(data, 0, 2)
  const vertices = new T.InterleavedBuffer(new Float32Array(data, 8, nv * 12), 12)
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.InterleavedBufferAttribute(vertices, 3, 0))
  geometry.setAttribute('normal', new T.InterleavedBufferAttribute(vertices, 3, 3))
  geometry.setAttribute('tangent', new T.InterleavedBufferAttribute(vertices, 4, 6))
  geometry.setAttribute('uv', new T.InterleavedBufferAttribute(vertices, 2, 10))
  geometry.setIndex(new T.BufferAttribute(new Uint16Array(data, 8 + nv * 48, ni), 1))
  ice.colorSpace = T.SRGBColorSpace
  for (const tex of [ice, bump, polish]) {
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.anisotropy = 4
  }
  const { mat, arrival } = silverMaterial(ice, bump, polish)
  const mesh = new T.Mesh(geometry, mat)
  mesh.name = 'Court | Rime'
  mesh.renderOrder = 120
  mesh.visible = false
  function dispose() {
    geometry.dispose()
    mat.dispose()
    for (const tex of [ice, bump, polish]) tex.dispose()
    mesh.removeFromParent()
  }
  return { mesh, arrival, dispose }
}
