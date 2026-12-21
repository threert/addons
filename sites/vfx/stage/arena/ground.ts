import * as T from 'three/webgpu'

// ImpactCrust samples a one-metre grid split along the x+z=1 diagonal.
// The scar vertices retain both height and XY placement on those triangles.
// Fit the local grid from these constraints and keep the surveyed outer bounds.
export function fitImpact(samples: Float32Array, x: number, z: number, half = 10) {
  const side = half * 2 + 1
  const y = new Float32Array(side * side)
  const originX = Math.floor(x) - half,
    originZ = Math.floor(z) - half
  const rows: { xs: number[]; weights: number[]; height: number }[] = []
  for (let i = 0; i < samples.length; i += 3) {
    const a = samples[i] - originX,
      b = -samples[i + 2] - originZ
    if (a < 1 || b < 1 || a >= side - 2 || b >= side - 2 || samples[i + 1] > 0.05) continue
    const u = a - Math.floor(a),
      v = b - Math.floor(b)
    const k = Math.floor(b) * side + Math.floor(a)
    const lower = u + v <= 1
    const xs = lower ? [k, k + 1, k + side] : [k + side + 1, k + 1, k + side]
    const weights = lower ? [1 - u - v, u, v] : [u + v - 1, 1 - v, 1 - u]
    rows.push({ xs, weights, height: samples[i + 1] - 0.035 })
  }
  // The one-time projection only runs when the take first opens.
  for (let step = 0; step < 48; step++) {
    for (const {
      xs: [a, b, c],
      weights: [u, v, w],
      height,
    } of rows) {
      const residual = (height - y[a] * u - y[b] * v - y[c] * w) * 0.65
      y[a] = Math.min(0, y[a] + u * residual)
      y[b] = Math.min(0, y[b] + v * residual)
      y[c] = Math.min(0, y[c] + w * residual)
    }
  }
  return { y, side, originX, originZ }
}

export function excavated(original: T.BufferGeometry, scar: T.BufferGeometry, point: number[]) {
  const samples = scar.attributes.position.array as Float32Array
  const { y, side, originX, originZ } = fitImpact(samples, point[0], -point[2])
  original.computeBoundingBox()
  const { min, max } = original.boundingBox!
  const positions: number[] = [],
    uv: number[] = [],
    triangles: number[] = []
  const n = side + 2
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = i === 0 ? min.x : i === n - 1 ? max.x : originX + i - 1
      const z = j === 0 ? min.z : j === n - 1 ? max.z : originZ + j - 1
      const h = i > 0 && j > 0 && i < n - 1 && j < n - 1 ? y[(j - 1) * side + i - 1] : 0
      positions.push(x, h, -z)
      uv.push((x - min.x) / (max.x - min.x), (z - min.z) / (max.z - min.z))
      if (i < n - 1 && j < n - 1) {
        const k = j * n + i
        triangles.push(k, k + 1, k + n, k + n + 1, k + n, k + 1)
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setIndex(triangles)
  geo.computeVertexNormals()
  geo.computeTangents()
  return geo
}
