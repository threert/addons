import { defaultFlock, type FlockSettings } from '../fixtures/samples/flock/settings.ts'

export interface Bird {
  x: number
  y: number
  vx: number
  vy: number
}
export interface Observation extends Bird {
  batch: number
  index: number
  life: number
  age: number
  fx: number
  fy: number
  hits: number
  examined: number
}
export const width = 16,
  height = 12
const bird = (x: number, y: number, vx: number, vy: number) => ({ x, y, vx, vy })
export const seeds = [
  bird(-0.2, -0.1, 1, 0),
  bird(0.2, -0.1, 1, 0), // cohesion across cells
  bird(1.02, 1, 0, 1),
  bird(1.08, 1, 0, 1), // short-range repulsion
  bird(-2, -2, 1, 0),
  bird(-1.8, -2, -1, 0), // alignment and force cap
  bird(7.91, 0.9, 0, 1),
  bird(-7.91, 0.9, 0, 1), // opposite edges of the grid
  bird(3.3, -1.3, 1, 0),
  bird(3.3, -1.3, 1, 0), // coincident pair
  bird(0, -5.995, 0, -1),
  bird(4, 3, 0, 1), // wrapping and free flight
]
const wrap = (x: number, size: number) => x - size * Math.floor(x / size + 0.5)

/** Independent all-pairs model. Integrate before steering to match the
 * pool submission boundary. The CPU model has no cell or bitset index. */
export function step(rows: readonly Bird[], dt: number, c: FlockSettings = defaultFlock) {
  const moved = rows.map(({ x, y, vx, vy }) => ({
    x: wrap(x + vx * dt, width),
    y: wrap(y + vy * dt, height),
    vx,
    vy,
  }))
  return moved.map((self, i) => {
    let hits = 0,
      fx = 0,
      fy = 0,
      ax = 0,
      ay = 0,
      cx = 0,
      cy = 0
    for (const [j, other] of moved.entries()) {
      if (i === j) continue
      const dx = wrap(other.x - self.x, width),
        dy = wrap(other.y - self.y, height)
      const d = Math.hypot(dx, dy)
      if (d > c.radius) continue
      hits++
      ax += other.vx - self.vx
      ay += other.vy - self.vy
      cx += dx
      cy += dy
      if (d < c.spacing) {
        const weight = c.separation * (1 - d / c.spacing)
        if (d <= 1e-6) fx += j < i ? weight : -weight
        else {
          fx -= (weight * dx) / d
          fy -= (weight * dy) / d
        }
      }
    }
    if (hits) {
      fx += (ax * c.alignment + cx * c.cohesion) / hits
      fy += (ay * c.alignment + cy * c.cohesion) / hits
    }
    const speed = Math.hypot(self.vx, self.vy)
    const adjust = ((c.cruiseSpeed - speed) * c.drive) / Math.max(speed, 1e-5)
    fx += adjust * self.vx
    fy += adjust * self.vy
    const acceleration = Math.hypot(fx, fy)
    if (acceleration > c.maxAcceleration) {
      fx *= c.maxAcceleration / acceleration
      fy *= c.maxAcceleration / acceleration
    }
    const vx = self.vx + dt * fx,
      vy = self.vy + dt * fy
    const scale = Math.min(1, c.maxSpeed / Math.max(Math.hypot(vx, vy), 1e-5))
    return { x: self.x, y: self.y, vx: vx * scale, vy: vy * scale, fx, fy, hits }
  })
}
