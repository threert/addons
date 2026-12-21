export interface RockSeed {
  mesh: number
  orbit: number
  start: number
  theta: number
  height: number
  delay: number
  size: number
  axis: number[]
  orientation: number[]
}
export interface Orbits {
  origin: number[]
  tilt: number[]
  size: number[]
  delay: number
  speed: number
  tumble: number
  arrive: number
  min: number
  max: number
  first: RockSeed[]
  steps: [number, number, number, number, number][]
}
const f = Math.fround
const sat = (v: number) => Math.min(1, Math.max(0, v))
export function integrate(o: Orbits, p: RockSeed, delay = 0) {
  let theta = p.theta,
    tumble = 0
  const k = sat((p.orbit - o.min) / (o.max - o.min))
  const deg = Math.PI / 180
  return o.steps.map((s, i) => {
    if (!i) return { theta: theta * deg, r: 0, size: 0, tumble: 0 }
    const age = s[1],
      dt = s[2]
    const [, , , spin, c] = o.steps[i - delay]
    const a = sat((age - p.delay) / o.arrive)
    const pull = sat(1.6 * c - 0.6 * k)
    const keep = 1 - pull * pull
    const r = (p.start + (p.orbit - p.start) * (1 - (1 - a) ** 3)) * keep
    theta = f(theta + f((o.speed / Math.max(0.6, r) ** 1.15) * spin * (1 + 4 * pull) * dt))
    tumble += deg * o.tumble * (0.5 + p.size) * dt * (1 + 3 * pull)
    return { theta: theta * deg, r, size: p.size * sat(4 * a) * keep, tumble }
  })
}
export function locateOrbit(o: Orbits, t: number) {
  const s = o.steps
  let i = 0,
    end = s.length - 1
  while (i + 1 < end) {
    const mid = (i + end) >> 1
    if (s[mid][0] <= t) i = mid
    else end = mid
  }
  return { i, u: sat((t - s[i][0]) / (s[i + 1][0] - s[i][0])) }
}
