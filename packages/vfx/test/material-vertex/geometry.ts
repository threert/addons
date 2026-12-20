import * as T from 'three/webgpu'

export function geometry() {
  const g = new T.PlaneGeometry()
  const colors: number[] = [],
    axes: number[] = [],
    data: number[] = []
  const coords = g.getAttribute('uv')
  for (let i = 0; i < coords.count; i++) {
    const u = coords.getX(i),
      v = coords.getY(i)
    colors.push(255 * u, 255 * v, 0, 255 * u)
    axes.push(u, 0, 0)
    // Different provoking vertices for each of the two indexed triangles.
    data.push([0.25, 0.875, 0.75, 0.125][i], 0.5)
  }
  g.setAttribute('color', new T.Uint8BufferAttribute(colors, 4, true))
  g.setAttribute('bend-axis', new T.Int32BufferAttribute(axes, 3))
  const buffer = new T.InterleavedBuffer(new Float32Array(data), 2)
  g.setAttribute('panel', new T.InterleavedBufferAttribute(buffer, 1, 0))
  g.setAttribute('weight', new T.InterleavedBufferAttribute(buffer, 1, 1))
  return g
}
