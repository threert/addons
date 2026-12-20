const maxStep = Math.fround(0.03)

/** Both GPU motion paths follow createMotion's fixed grid, shortened first
 * interval and reference seek. All particles of a burst share this grid. */
export function motionGrid(age: number, birth: number, stepSeconds: number) {
  if (
    !Number.isFinite(age) ||
    !Number.isFinite(birth) ||
    !Number.isFinite(stepSeconds) ||
    age < 0 ||
    stepSeconds < 0
  )
    throw RangeError('Invalid particle state time')
  const time = age + Math.max(0, birth)
  const step = stepSeconds || time / Math.max(1, Math.ceil(Math.fround(Math.fround(time) / maxStep)))
  const phase = step ? birth / step : 0
  const fraction = phase - Math.floor(phase)
  const first = fraction < 1e-9 || fraction > 1 - 1e-9 ? step : (1 - fraction) * step
  const full = age ? Math.max(0, Math.ceil((age - first) / step - 1e-9)) : 0
  if (!Number.isFinite(full) || full > 1e6) throw RangeError('Motion integration budget exceeded')
  const end = first + full * step
  const tail = age ? Math.min(1, Math.max(0, (end - age) / (full ? step : first))) : 1
  return { first, step, full, end, tail }
}

/** Only completed intervals enter persistent state. On a fractional frame
 * the shader can interpolate one interval without consuming that tick. */
export class StateClock {
  private complete = -1
  private age = 0
  private birth = 0
  private step = 0

  reset() {
    this.complete = -1
  }

  update(age: number, birth: number, stepSeconds: number, hasLinear = false) {
    const current = hasLinear && age > 0 && age < 1e-6 ? 0 : age
    const { first, step, full, tail } = motionGrid(current, birth, stepSeconds)
    let to = 0,
      blend = 0
    if (current > 0) {
      // Floating point residue at an exact boundary is not another substep.
      if (tail < 1e-9) to = full + 1
      else {
        to = full
        blend = 1 - tail
      }
    }
    const reset =
      this.complete < 0 || age < this.age || birth !== this.birth || step !== this.step || to < this.complete
    const from = reset ? 0 : this.complete
    this.age = age
    this.birth = birth
    this.step = step
    this.complete = to
    return { first, step, blend, from, to, steps: to - from, reset }
  }
}
