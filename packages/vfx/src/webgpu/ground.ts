import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import type { SurfaceView, Vec3 } from '../types.ts'
import { windowPrimitive, type Shape } from './meshes.ts'

export interface Ground {
  name: string
  view: SurfaceView
}
export function elevation(ground: Ground, x: number, z: number) {
  return ground.view.height(ground.name, x, z)?.position[1]
}

/** Project the tessellated primitive. Drop triangles outside finite terrain. */
export function groundBatch(root: T.Group, shape: Shape, capacity: number) {
  const { primitive, material } = windowPrimitive(shape, true)
  const positions = primitive.getAttribute('position'),
    uv = primitive.getAttribute('uv')
  const triangles = primitive.index!,
    vertices = positions.count
  const stride = 13,
    valid = new Uint8Array(vertices)
  // Grow by pages so a high global mesh limit has a modest initial cost.
  const perPage = Math.min(64, capacity)
  function allocate() {
    const data = new Float32Array(perPage * vertices * stride)
    const stream = new T.InterleavedBuffer(data, stride).setUsage(T.DynamicDrawUsage)
    const indices = new Uint32Array(perPage * triangles.count)
    const index = new T.BufferAttribute(indices, 1).setUsage(T.DynamicDrawUsage)
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.InterleavedBufferAttribute(stream, 3, 0))
    g.setAttribute('uv', new T.InterleavedBufferAttribute(stream, 2, 3))
    g.setAttribute('fxStyle', new T.InterleavedBufferAttribute(stream, 4, 5))
    g.setAttribute('fxPaint', new T.InterleavedBufferAttribute(stream, 4, 9))
    g.setIndex(index)
    g.setDrawRange(0, 0)
    const mesh = new T.Mesh(g, material)
    mesh.name = material.name
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    root.add(mesh)
    return { mesh, data, stream, index, indices, vertices: 0, used: 0 }
  }
  const pages = [allocate()]
  let count = 0
  // Do not spend a limited grant on a patch outside the finite surface.
  // A fully covered patch usually needs just three samples to qualify.
  function covered(ground: Ground, center: Vec3, size: number) {
    valid.fill(0)
    const hit = (i: number) => {
      if (!valid[i]) {
        const x = center[0] + positions.getX(i) * size,
          z = center[2] + positions.getZ(i) * size
        valid[i] = elevation(ground, x, z) === undefined ? 1 : 2
      }
      return valid[i] === 2
    }
    for (let i = 0; i < triangles.count; i += 3) {
      if (hit(triangles.getX(i)) && hit(triangles.getX(i + 1)) && hit(triangles.getX(i + 2))) return true
    }
    return false
  }
  function add(
    ground: Ground,
    center: Vec3,
    size: number,
    clearance: number,
    age: number,
    focus: number,
    tint: Vec3,
    gain: number,
  ) {
    if (count >= capacity) throw RangeError('Projected window capacity exceeded')
    const page = pages[Math.floor(count++ / perPage)] ?? (pages[pages.length] = allocate())
    const { data, indices, vertices: base } = page
    for (let i = 0; i < vertices; i++) {
      const x = center[0] + positions.getX(i) * size,
        z = center[2] + positions.getZ(i) * size
      const height = elevation(ground, x, z)
      valid[i] = Number(height !== undefined)
      if (height === undefined) continue
      const k = (base + i) * stride
      data[k] = x
      data[k + 1] = height + clearance
      data[k + 2] = z
      data[k + 3] = uv.getX(i)
      data[k + 4] = uv.getY(i)
      data[k + 5] = age
      data[k + 6] = focus
      data.set(tint, k + 9)
      data[k + 12] = gain
    }
    page.vertices += vertices
    for (let i = 0; i < triangles.count; i += 3) {
      const a = triangles.getX(i),
        b = triangles.getX(i + 1),
        c = triangles.getX(i + 2)
      if (!valid[a] || !valid[b] || !valid[c]) continue
      indices[page.used++] = base + a
      indices[page.used++] = base + b
      indices[page.used++] = base + c
    }
  }

  function finish() {
    let calls = 0,
      triangles = 0,
      bytes = 0
    for (const page of pages) {
      const { mesh, stream, index, used, vertices } = page
      mesh.visible = used > 0
      mesh.geometry.setDrawRange(0, used)
      if (used) {
        stream.clearUpdateRanges()
        stream.addUpdateRange(0, vertices * stride)
        stream.needsUpdate = true
        index.clearUpdateRanges()
        index.addUpdateRange(0, used)
        index.needsUpdate = true
        calls++
        triangles += used / 3
        bytes += 4 * (vertices * stride + used)
      }
      page.used = page.vertices = 0
    }
    count = 0
    return { calls, triangles, bytes }
  }
  function dispose() {
    const allocated = pages.splice(0)
    releaseDrawResources([
      ...allocated.flatMap(({ mesh }) => [() => mesh.removeFromParent(), mesh.geometry]),
      primitive,
      material,
    ])
  }
  function abort() {
    for (const page of pages) page.vertices = page.used = 0
    count = 0
  }
  return {
    covered,
    add,
    abort,
    finish,
    dispose,
    get poolBytes() {
      return pages.reduce((n, p) => n + p.data.byteLength + p.indices.byteLength, valid.byteLength)
    },
  }
}
