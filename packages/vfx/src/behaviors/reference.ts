import { check, child } from '../error.ts'
import type { Vec3 } from '../types.ts'
import { checkBehaviorCapacity } from './plan.ts'
import { resolveAnchors, scalar, vector } from './validate.ts'
import type {
  BehaviorAnchors,
  BehaviorInput,
  BehaviorLeaf,
  BehaviorLibraryPlan,
  BehaviorModule,
  BehaviorParticle,
  BehaviorPoint,
  BehaviorSample,
  SwarmModule,
} from './types.ts'

const ZERO: Vec3 = [0, 0, 0],
  X: Vec3 = [1, 0, 0]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const length = (a: Vec3) => Math.sqrt(dot(a, a))
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const sat = (v: number) => Math.min(1, Math.max(0, v))
const limit = (v: Vec3, max: number) => scale(v, Math.min(1, max / Math.max(length(v), 1e-6)))

/** Closest points of the swept particle segment and the obstacle spine.
 * Recompute the travel fraction if the spine projection hits an end cap. */
function avoidance(p: Vec3, v: Vec3, from: Vec3, to: Vec3, m: Extract<BehaviorModule, { kind: 'avoid' }>) {
  const path = scale(v, m.anticipation),
    axis = sub(to, from),
    delta = sub(p, from)
  const a = dot(path, path),
    b = dot(path, axis),
    c = dot(axis, axis),
    d = dot(path, delta),
    e = dot(axis, delta)
  const det = a * c - b * b
  let t = 0,
    u = 0
  if (a > 1e-12) {
    if (c <= 1e-12) t = sat(-d / a)
    else {
      if (det > a * c * 1e-6) t = sat((b * e - c * d) / det)
      u = (b * t + e) / c
      if (u < 0) t = sat(-d / a)
      if (u > 1) t = sat((b - d) / a)
      u = sat(u)
    }
  } else if (c > 1e-12) u = sat(e / c)
  const nearest = sub(add(delta, scale(path, t)), scale(axis, u))
  const distance = length(nearest)
  if (distance >= m.radius + m.clearance) return ZERO
  let away = nearest
  if (distance < 1e-6) {
    away = sub(delta, scale(axis, c > 1e-12 ? sat(e / c) : 0))
    if (length(away) < 1e-6) {
      away = c > 1e-12 ? cross(axis, Math.abs(axis[0]) < 0.9 * Math.sqrt(c) ? X : [0, 1, 0]) : X
    }
  }
  return scale(
    away,
    (sat((m.radius + m.clearance - distance) / m.clearance) * m.strength) / Math.max(length(away), 1e-12),
  )
}

function influence(
  m: Exclude<BehaviorLeaf, SwarmModule>,
  particle: BehaviorParticle,
  point: (p: BehaviorPoint) => Vec3,
): Vec3 {
  const { position: p, velocity: v } = particle
  switch (m.kind) {
    case 'arrive': {
      const offset = sub(point(m.target), p),
        range = length(offset),
        stop = m.stopRadius ?? 0
      const speed = m.speed * sat((range - stop) / (m.slowRadius - stop))
      return scale(sub(scale(offset, speed / Math.max(range, 1e-6)), v), 1 / m.response)
    }
    case 'vortex': {
      const start = point(m.from),
        segment = sub(point(m.to), start),
        extent = length(segment)
      if (extent <= 1e-6) return ZERO
      const axis = scale(segment, 1 / extent),
        offset = sub(p, start),
        along = dot(offset, axis)
      const t = sat(along / extent),
        radial = scale(sub(offset, scale(axis, along)), 1 / m.radius)
      const fade = sat(1 - length(radial))
      const lateral = sub(scale(cross(axis, radial), m.swirl), scale(radial, m.pull))
      return scale(add(lateral, scale(axis, m.lift)), 4 * t * (1 - t) * fade * fade)
    }
    case 'surface': {
      const axis = scale(m.normal, 1 / length(m.normal))
      const height = dot(sub(p, point(m.point)), axis)
      return scale(axis, (m.height - height) * m.stiffness - dot(v, axis) * m.damping)
    }
    case 'avoid':
      return avoidance(p, v, point(m.from), point(m.to), m)
  }
}

/** CPU uses sparse ordered lists, independent of the GPU's two-level bitset. */
function neighborhood(m: SwarmModule, rows: readonly BehaviorParticle[], cap: number) {
  const [w, h, d] = m.buckets
  const wrap = (n: number, period: number) => ((n % period) + period) % period
  const key = (x: number, y: number, z: number) => wrap(x, w) + w * (wrap(y, h) + h * wrap(z, d))
  const cell = (x: number) => Math.floor(Math.fround(Math.fround(x) / Math.fround(m.radius)))
  const cells = rows.map(({ position: [x, y, z] }) => [cell(x), cell(y), cell(z)])
  const bins = new Map<number, number[]>()
  for (const [i, [x, y, z]] of cells.entries()) {
    const hash = key(x, y, z)
    if (!bins.has(hash)) bins.set(hash, [])
    bins.get(hash)!.push(i)
  }
  return function query(i: number) {
    const [x, y, z] = cells[i],
      self = rows[i],
      speed = length(self.velocity)
    let examined = 0,
      neighbors = 0,
      truncated = false
    let separation = ZERO,
      alignment = ZERO,
      cohesion = ZERO
    // Current bucket first. In exact mode each slot can be visited at most once.
    scan: for (let visit = -1; visit < 27; visit++) {
      if (visit === 13) continue
      const k = visit < 0 ? 13 : visit
      const bucket = key(x + (k % 3) - 1, y + (Math.floor(k / 3) % 3) - 1, z + Math.floor(k / 9) - 1)
      for (const j of bins.get(bucket) ?? []) {
        if (j === i) continue
        if (examined === cap) {
          truncated = true
          break scan
        }
        examined++
        const peer = rows[j],
          offset = sub(peer.position, self.position),
          dist = length(offset)
        if (dist > m.radius) continue
        if (dist < m.spacing) {
          const away = dist > 1e-6 ? scale(offset, -1 / dist) : scale(X, j < i ? 1 : -1)
          separation = add(separation, scale(away, 1 - dist / m.spacing))
        }
        if ((m.viewCos ?? -1) > -1 && dot(offset, self.velocity) < m.viewCos! * speed * dist) continue
        alignment = add(alignment, peer.velocity)
        cohesion = add(cohesion, offset)
        neighbors++
      }
    }
    let force = scale(separation, m.separation)
    if (neighbors) {
      force = add(force, scale(sub(scale(alignment, 1 / neighbors), self.velocity), m.alignment))
      force = add(force, scale(cohesion, m.cohesion / neighbors))
    }
    return { force, examined, neighbors, truncated }
  }
}

/** One post-integration stage submission. Pass a frozen snapshot of the live
 * positions at the end of the pool step. Only velocities change here. */
export function evaluateBehavior(
  plan: BehaviorLibraryPlan,
  id: string,
  particles: readonly BehaviorParticle[],
  dt: number,
  anchors: BehaviorAnchors = {},
): readonly BehaviorSample[] {
  check(Array.isArray(particles), '/particles', 'expected particle rows')
  const program = checkBehaviorCapacity(plan, id, Math.max(1, particles.length))
  scalar(dt, '/dt', 0, 1e6)
  const positions = resolveAnchors(plan.source, program, anchors)
  const point = (p: BehaviorPoint) => (typeof p === 'string' ? positions[p] : p)
  for (const [i, row] of particles.entries()) {
    const path = child('/particles', i)
    vector(row?.position, path + '/position')
    vector(row?.velocity, path + '/velocity')
  }
  const query = program.swarm ? neighborhood(program.swarm, particles, program.candidates) : undefined
  const { maxSpeed, maxAcceleration } = program.source
  const { graph } = program
  // Slots are overwritten in dependency order for each particle.
  const values: Vec3[] = []
  function combine(inputs: readonly BehaviorInput[]) {
    let sum = ZERO
    for (const { slot, weight } of inputs) sum = add(sum, scale(values[slot], weight))
    return sum
  }
  return particles.map((row, i) => {
    const { force, examined, neighbors, truncated } = query?.(i) ?? {
      force: ZERO,
      examined: 0,
      neighbors: 0,
      truncated: false,
    }
    for (const [slot, step] of graph.steps.entries()) {
      const m = step.module
      if (m.kind === 'stack') {
        const value = combine(step.inputs)
        values[slot] = m.maxAcceleration === undefined ? value : limit(value, m.maxAcceleration)
      } else values[slot] = m.kind === 'swarm' ? force : influence(m, row, point)
    }
    const acceleration = limit(combine(graph.output), maxAcceleration)
    const velocity = dt === 0 ? row.velocity : limit(add(row.velocity, scale(acceleration, dt)), maxSpeed)
    return { position: row.position, velocity, acceleration, examined, neighbors, truncated }
  })
}
