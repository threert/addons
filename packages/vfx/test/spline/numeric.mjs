import assert from 'node:assert/strict'
import { createPath, transformVector } from '../../src/spatial/index.ts'

export function loop(points, closed = true) {
  const n = points.length
  const control = (i, sign) => {
    const a = points[(i + n - 1) % n],
      b = points[(i + 1) % n]
    return points[i].map((v, j) => v + (sign * (b[j] - a[j])) / 6)
  }
  return {
    kind: 'spline',
    closed,
    arcLength: true,
    from: points[0],
    segments: points.map((_, i) => {
      const next = (i + 1) % n
      return { kind: 'bezier', controls: [control(i, 1), control(next, -1)], to: points[next] }
    }),
  }
}
export const knots = [
  [1, 0, 0],
  [0.2, 0.8, 1],
  [-1, 1, -1],
  [-1.3, -0.5, 0.4],
  [0.6, -1, 0.3],
]

export const dot = (a, b) => a.reduce((n, v, i) => n + v * b[i], 0)
export const gap = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
export function near(a, b, tolerance = 1e-8) {
  const error = typeof a === 'number' ? Math.abs(a - b) : gap(a, b)
  assert.ok(error <= tolerance, 'error ' + error + ' > ' + tolerance + ' between ' + a + ' and ' + b)
}
export function checkFrame(f) {
  const { tangent: x, normal: y, binormal: z, rotation: q } = f
  for (const axis of [x, y, z, q]) near(dot(axis, axis), 1, 1e-12)
  for (const ab of [
    [x, y],
    [y, z],
    [z, x],
  ])
    near(dot(...ab), 0, 1e-12)
  const pose = { rotation: q, scale: [1, 1, 1] }
  near(transformVector(pose, [1, 0, 0]), x, 1e-12)
  near(transformVector(pose, [0, 1, 0]), y, 1e-12)
  near(transformVector(pose, [0, 0, 1]), z, 1e-12)
  assert.ok([f, ...[x, y, z, q, f.position]].every(Object.isFrozen))
}

// Independent dense de Casteljau polygon, including lines and closing edges.
function reference(d, n) {
  let base = d.from,
    length = 0
  const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
  for (const s of d.segments) {
    if (s.kind === 'line') length += gap(base, s.to)
    else {
      const [a, b] = s.controls
      let prev = base
      for (let j = 1; j <= n; j++) {
        const t = j / n,
          p = lerp(base, a, t),
          q = lerp(a, b, t),
          r = lerp(b, s.to, t)
        const next = lerp(lerp(p, q, t), lerp(q, r, t), t)
        length += gap(prev, next)
        prev = next
      }
    }
    base = s.to
  }
  return length + (d.closed ? gap(base, d.from) : 0)
}
export function numeric() {
  const source = loop(knots),
    path = createPath(source)
  const raw = createPath({ ...source, arcLength: false })
  const open = createPath({ ...source, closed: false })
  const polygon = reference(source, 32768)
  let maxInversion = 0,
    maxFrame = 0,
    minRotation = 1
  const samples = 2048
  let last
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    const f = path.sample(t),
      a = raw.sample(f.t),
      m = raw.sampleDistance(t * path.length)
    near(f.distance, t * path.length, 1e-12)
    checkFrame(f)
    maxInversion = Math.max(
      maxInversion,
      gap(f.position, a.position),
      gap(f.position, m.position),
      Math.abs(f.distance - a.distance),
    )
    maxFrame = Math.max(
      maxFrame,
      gap(f.normal, a.normal),
      gap(f.tangent, m.tangent),
      gap(f.binormal, a.binormal),
    )
    if (last) minRotation = Math.min(minRotation, dot(f.rotation, last.rotation))
    last = f
  }
  const before = gap(open.sample(1).normal, open.sample(0).normal)
  const after = gap(path.sample(1 - 1e-10).normal, path.sample(0).normal)
  near(path.length, polygon, 1e-7)
  assert.ok(maxInversion < 1e-10 && maxFrame < 1e-10)
  assert.ok(minRotation > 0.999)
  assert.ok(before > 0.1 && after < 1e-7)
  return {
    samples: samples + 1,
    segments: source.segments.length,
    length: path.length,
    polygon,
    lengthError: Math.abs(path.length - polygon),
    maxInversion,
    maxFrame,
    minRotation,
    normalGap: { before, after },
  }
}
