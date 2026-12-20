type Vector = [number, number, number]
type Sample = { p: Vector; v: Vector }
export type Sweep = (
  | { kind: 'stream'; length: number; turns: number; expand: number }
  | { kind: 'converge'; turns: number; power: number }
  | { kind: 'burst'; drag: number }
  | { kind: 'wake' }
) & {
  /** Local wobble amplitude in metres. */
  wobble: number
  /** Optional visual cycle, independent of the owner's logical lifetime.
   * Repeating cycles are prefilled. Single cycles hold their final sample. */
  cycle?: { period: readonly [number, number]; repeat: boolean }
}
export type SweepSeed = [number, number, number, number]

export function sweepTime(s: Sweep, seeds: SweepSeed, age: number) {
  // Integer microseconds agree with the scheduler. Do the remainder before
  // converting to float so different GPU division precision cannot wrap early.
  const [, , ticks, offset] = seeds
  const total = Math.round(age * 1e6) + offset,
    period = ticks * 1e-6
  const phase = (s.cycle?.repeat ? total % ticks : Math.min(ticks, total)) / ticks
  return { period, phase, t: phase * period, held: phase >= 1 }
}

/** Evaluate displacement and its derivative in the launch frame. */
export function sampleSweep(s: Sweep, state: Sample, seeds: SweepSeed, age: number) {
  const [a, b] = seeds
  const timing = sweepTime(s, seeds, age)
  const { t, phase, period } = timing,
    rate = 1 / period
  const { p, v } = state
  if (s.kind === 'stream') {
    const radians = s.turns * 2 * Math.PI,
      theta = radians * phase
    const co = Math.cos(theta),
      si = Math.sin(theta)
    const x = co * p[0] - si * p[1],
      y = si * p[0] + co * p[1]
    const k = 1 + s.expand * phase,
      z = s.length * (0.6 + 0.4 * a)
    p[0] = x * k + v[0] * t
    p[1] = y * k + v[1] * t
    p[2] += z * phase + v[2] * t
    v[0] += (s.expand * x - radians * y * k) * rate
    v[1] += (s.expand * y + radians * x * k) * rate
    v[2] += z * rate
  } else if (s.kind === 'converge') {
    const radians = s.turns * 2 * Math.PI * (0.6 + 0.8 * a),
      theta = radians * phase * phase
    const co = Math.cos(theta),
      si = Math.sin(theta)
    const k = (1 - phase) ** s.power
    const derivative = -s.power * (1 - phase) ** (s.power - 1) * rate
    const omega = 2 * radians * phase * rate
    const x = p[0] + v[0] * t,
      y = p[1] + v[1] * t,
      z = p[2] + v[2] * t
    const dx = co * x + si * z,
      dz = co * z - si * x
    const vx = co * v[0] + si * v[2],
      vz = co * v[2] - si * v[0]
    p[0] = dx * k
    p[1] = y * k
    p[2] = dz * k
    v[0] = vx * k + dx * derivative + omega * p[2]
    v[1] = v[1] * k + y * derivative
    v[2] = vz * k + dz * derivative - omega * p[0]
  } else if (s.kind === 'wake') {
    // The anchor is already in world space. Only its local spread and
    // drift belong here, before the renderer applies the sampled pose.
    for (let i = 0; i < 3; i++) {
      const launch = p[i]
      p[i] = launch * (0.25 + 0.75 * phase) + v[i] * t
      v[i] += 0.75 * launch * rate
    }
  } else {
    const drag = s.drag,
      decay = Math.exp(-drag * t)
    const travel = drag ? -Math.expm1(-drag * t) / drag : t
    for (let i = 0; i < 3; i++) {
      p[i] += v[i] * travel
      v[i] *= decay
    }
  }
  if (s.wobble) {
    let omega: Vector, shift: Vector
    if (s.kind === 'wake') {
      const x = Math.floor(a * 4096) / 4096,
        y = Math.floor(b * 4096) / 4096
      const z = (a - x) * 4096,
        w = (b - y) * 4096
      omega = [3.1 + 4 * x, 2.3 + 4 * z, 2.7 + 4 * y]
      shift = [40 * y, 40 * w, 40 * x]
    } else {
      omega = [3.1 + 4 * a, 2.3 + 4 * b, 2.7 + 4 * a]
      shift = [40 * b, 40 * a, 20 * (a + b)]
    }
    for (let i = 0; i < 3; i++) {
      const angle = omega[i] * t + shift[i],
        sin = Math.sin(angle)
      p[i] += s.wobble * phase * sin
      v[i] += s.wobble * (rate * sin + phase * omega[i] * Math.cos(angle))
    }
  }
  return timing
}
