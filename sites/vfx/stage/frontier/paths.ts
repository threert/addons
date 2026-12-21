import { Vector3 } from 'three/webgpu'
import type { Vec3 } from '@threert/vfx'

// The exporter has already changed handedness. Positions are world meters.
export interface Contact {
  number: number
  when: number
  point: Vec3
  above: boolean
  start: number
  duration: number
  goal: Vec3
  axis: Vec3
  radius: number
}
export interface Take {
  hits: Contact[]
  stages: { age: number; stage: string; center: Vec3 }[]
  references: { age: number; key: string; stage: string }[]
}
export type Scene = 'hole' | 'field'
export type Run = 'standard' | 'delayed' | 'silent' | 'clear' | 'recorded' | 'wall'
export const times = {
  recover: 0.45,
  open: 0.7,
  hold: 1.05,
  surge: 2.75,
  collapse: 4.05,
  quiet: 4.5,
  flash: 4.9,
  clear: 2.3,
}
export const us = (t: number) => Math.round(t * 1e6)
export const sec = (u: number) => u / 1e6
export const clock = (t: number) => sec(us(t))
export const worldUp = new Vector3(0, 1, 0)

const chord = [
  [-20, 15, 1.31, 1.46],
  [-4, 32, 1.52, 1.65],
  [13, 20, 1.26, 1.84],
  [-13, -5, 2.14, 2.07],
  [6, 10, 1.07, 2.16],
  [18, 1, 1.66, 2.37],
  [-24, 5, 1.94, 2.58],
  [-6, 7, 1.36, 2.79],
  [1, -1, 2.28, 3.01],
  [-10, -12, 1.82, 3.22],
  [9, 21, 1.56, 3.35],
  [-16, 19, 1.42, 3.57],
  [13, -6, 1.68, 3.81],
  [-3, 15, 1.22, 3.93],
  [5, -14, 3.12, 4.38],
]

export interface Flight {
  number: number
  start: number
  duration: number
  due: number
  radius: number
  axis: Vector3
  goal: Vector3
}
export interface Hit {
  at: number
  point: Vector3
  normal: Vector3
  surface: 'ground' | 'air' | 'wall'
}
export interface Path extends Flight {
  hit?: Hit
  from?: Vector3
}
export interface Wall {
  center: Vector3
  normal: Vector3
  across: Vector3
  width: number
  height: number
}

export function fieldPaths(): Flight[] {
  const yaw = (49.73 * Math.PI) / 180
  const forward = new Vector3(Math.sin(yaw), 0, -Math.cos(yaw))
  const right = new Vector3().crossVectors(forward, worldUp)
  return chord.map(([x, z, radius, due], i) => {
    const duration = i === 14 ? 1.55 : 1.06 + 0.22 * ((i * 0.437) % 1)
    const goal = forward
      .clone()
      .multiplyScalar(32 + z)
      .addScaledVector(right, x)
    const axis = right
      .clone()
      .multiplyScalar(0.8 + 0.17 * Math.sin(i * 4.761))
      .add(worldUp)
      .addScaledVector(forward, 0.31 + 0.18 * Math.cos(i * 3.4))
      .normalize()
    return { number: i + 1, due, start: clock(due - duration), duration: clock(duration), radius, goal, axis }
  })
}

export function locate(path: Path, at: number, result = new Vector3()) {
  const u = Math.min(1, Math.max(0, (at - path.start) / path.duration))
  if (path.from) return result.lerpVectors(path.from, path.goal, 1 - (1 - u) ** 2.4)
  return result
    .copy(path.goal)
    .addScaledVector(worldUp, path.radius * 0.55)
    .addScaledVector(path.axis, (1 - u) * (48 + 8 * path.radius) * (1 + 0.23 * u))
}

// A finite two-sided vertical panel. Its position sets up a known encounter.
// Intersection uses the actual trajectory of *every* center, never a shot ID.
export function panel(path: Flight, at: number): Wall {
  const normal = path.axis.clone().setY(0).normalize()
  return {
    center: locate(path, at),
    normal,
    across: new Vector3().crossVectors(worldUp, normal),
    width: 8,
    height: 9,
  }
}
export function intersect(path: Flight, wall: Wall): Hit | undefined {
  const tmp = new Vector3()
  const d = (t: number) => locate(path, t, tmp).sub(wall.center).dot(wall.normal)
  let lo = path.start,
    hi = path.due
  const head = d(lo)
  if (head * d(hi) > 0 || Math.abs(path.axis.dot(wall.normal)) < 1e-8) return
  // The original path is monotone in distance along its axis.
  for (let i = 0; i < 42; i++) {
    const mid = (lo + hi) / 2
    if (d(mid) * head > 0) lo = mid
    else hi = mid
  }
  const point = locate(path, hi)
  tmp.copy(point).sub(wall.center)
  if (Math.abs(tmp.y) > wall.height / 2 || Math.abs(tmp.dot(wall.across)) > wall.width / 2) return
  return {
    at: clock(hi),
    point,
    normal: wall.normal.clone().multiplyScalar(head < 0 ? -1 : 1),
    surface: 'wall',
  }
}

export function buildPaths(scene: Scene, run: Run, capture?: Take, obstacle?: Wall) {
  if (scene === 'hole') {
    const find = (key: string) => capture?.stages.find(s => s.stage === key)?.center
    const from = new Vector3(...(find('Fly') ?? [0.64, 3.5, -0.32]))
    const goal = new Vector3(...(find('Hold') ?? [14.79, 7.33, -14.44]))
    const at = run === 'delayed' ? 5.65 : times.flash
    const hit: Hit | undefined =
      run === 'silent' ? undefined : { at, point: goal.clone(), normal: worldUp.clone(), surface: 'air' }
    const path: Path = {
      number: 1,
      start: 0,
      from,
      goal,
      axis: from.clone().sub(goal).normalize(),
      duration: times.open,
      due: times.flash,
      radius: 1,
      hit,
    }
    return { paths: [path], wall: undefined }
  }
  const flights = fieldPaths()
  const wall = run === 'wall' ? (obstacle ?? panel(flights[14], 3.5)) : undefined
  if (run === 'recorded' && capture?.hits.length !== flights.length)
    throw Error('15 recorded contacts required')
  const paths = flights.map((p): Path => {
    if (run === 'recorded') {
      const row = capture!.hits.find(h => h.number === p.number)
      if (!row || row.when < row.start || !Number.isFinite(row.when))
        throw Error('Invalid contact ' + p.number)
      const axis = new Vector3(...row.axis).normalize()
      // source reports the actual point, but not a contact normal. Use the
      // reverse flight direction for airborne sparks and up for floor sparks.
      return {
        ...p,
        start: clock(row.start),
        duration: clock(row.duration),
        radius: row.radius,
        goal: new Vector3(...row.goal),
        axis,
        hit: {
          at: clock(row.when),
          point: new Vector3(...row.point),
          normal: row.above ? axis.clone() : worldUp.clone(),
          surface: row.above ? 'air' : 'ground',
        },
      }
    }
    const hit = wall && intersect(p, wall)
    return {
      ...p,
      hit: hit ?? { at: p.due, point: p.goal.clone(), normal: worldUp.clone(), surface: 'ground' },
    }
  })
  return { paths, wall }
}
