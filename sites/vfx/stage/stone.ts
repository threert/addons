import * as T from 'three/webgpu'

export function prepareStone(geo: T.BufferGeometry, pieces?: readonly { first: number }[]) {
  if (geo.hasAttribute('stoneEdgeA')) return
  const positions = geo.getAttribute('cutLocal').array
  const normals = geo.getAttribute('cutNormal').array
  const index = geo.getIndex()!.array
  const data = new Float32Array((positions.length / 3) * 14)
  data.fill(1000)
  for (let i = 0, j = 0; i < positions.length; i += 3, j += 14) {
    for (let k = 0; k < 3; k++) {
      data[j + k] = positions[i + k]
      data[j + k + 3] = normals[i + k]
    }
  }
  const a = new T.Vector3(),
    b = new T.Vector3(),
    temp = new T.Vector3()
  const origins = Array.from({ length: 8 }, () => new T.Vector3())
  const axes = origins.map(() => new T.Vector3())
  let lines = 0
  function addLine(i: number, j: number) {
    if (lines === 8) return
    const origin = origins[lines].fromArray(positions, i * 3)
    const axis = axes[lines].fromArray(positions, j * 3).sub(origin)
    if (axis.lengthSq() < 1e-6) return
    axis.normalize()
    for (let k = 0; k < lines; k++) {
      if (
        temp.crossVectors(axis, axes[k]).lengthSq() < 4e-6 &&
        temp.subVectors(origin, origins[k]).cross(axes[k]).lengthSq() < 1e-4
      )
        return
    }
    lines++
  }
  function write(i: number) {
    a.fromArray(positions, i * 3)
    for (let k = 0; k < lines; k++)
      data[i * 14 + 6 + k] = temp.subVectors(a, origins[k]).cross(axes[k]).length()
  }
  const points = new Map<number, number>()
  const borders = new Map<number, number>()
  const cut = geo.getAttribute('cutEdge')
  function point(i: number) {
    // Repeated triangle corners in the source carry identical floats.
    const h = positions[i * 3] + positions[i * 3 + 1] * Math.PI + positions[i * 3 + 2] * Math.SQRT2
    const known = points.get(h)
    if (known !== undefined) return known
    points.set(h, i)
    return i
  }
  function altitude(offset: number) {
    const k = offset % 3
    const t = offset - k
    const i = index[offset],
      j = index[t + ((k + 1) % 3)],
      u = index[t + ((k + 2) % 3)]
    lines = 0
    addLine(j, u)
    if (!lines) return
    data[i * 14 + 6 + k] = temp
      .fromArray(positions, i * 3)
      .sub(origins[0])
      .cross(axes[0])
      .length()
    data[j * 14 + 6 + k] = 0
    data[u * 14 + 6 + k] = 0
  }
  function border(offset: number, i: number, j: number) {
    const key = Math.min(i, j) * positions.length + Math.max(i, j)
    const other = borders.get(key)
    if (other === undefined) {
      borders.set(key, offset)
    } else {
      if (a.fromArray(normals, index[offset] * 3).dot(b.fromArray(normals, index[other] * 3)) < 0.886) {
        altitude(offset)
        altitude(other)
      }
      borders.delete(key)
    }
  }
  let piece = 1
  for (let i = 0; i < index.length; ) {
    const first = index[i]
    if (
      (pieces && piece < pieces.length && first >= pieces[piece].first) ||
      (!pieces && first === index[i + 3] && points.size)
    ) {
      points.clear()
      borders.clear()
      piece++
    }
    if (first === index[i + 3]) {
      const start = i
      lines = 0
      addLine(first, index[i + 2])
      do {
        addLine(index[i + 2], index[i + 1])
        i += 3
      } while (index[i] === first)
      addLine(index[i - 2], first)
      write(first)
      write(index[start + 2])
      for (let j = start; j < i; j += 3) write(index[j + 1])
    } else {
      if (!cut || cut.getX(first) < 0) {
        const u = point(first),
          v = point(index[i + 1]),
          z = point(index[i + 2])
        border(i, v, z)
        border(i + 1, z, u)
        border(i + 2, u, v)
      }
      i += 3
    }
  }
  // One static vertex buffer leaves room for the moving positions, normals
  // and per-fragment rebuild/cut channels on baseline WebGPU devices.
  const buffer = new T.InterleavedBuffer(data, 14)
  geo.setAttribute('cutLocal', new T.InterleavedBufferAttribute(buffer, 3, 0))
  geo.setAttribute('cutNormal', new T.InterleavedBufferAttribute(buffer, 3, 3))
  geo.setAttribute('stoneEdgeA', new T.InterleavedBufferAttribute(buffer, 4, 6))
  geo.setAttribute('stoneEdgeB', new T.InterleavedBufferAttribute(buffer, 4, 10))
}
