import type { Host } from '../../stage/cast.ts'

export const FALL = 1.68
export const FIRST = FALL + 0.34
export const INTERVAL = 0.39
export const END = 9.1
export const HZ = 45
export const GRID = [120, 96, 120] as const

// source performs the skill tick before the field's LateUpdate. A pending
// impulse is consumed by the next fixed step, which can have an earlier
// timestamp than the render frame. Reproduce the single precision clock too.
export const maxStep = Math.floor(END * HZ)
export const times = new Float32Array(maxStep + 1)
for (let i = 1; i <= maxStep; i++) times[i] = times[i - 1] + Math.fround(1 / HZ)

export function stepAt(t: number) {
  let i = Math.min(maxStep, Math.max(0, Math.floor(t * HZ)))
  const threshold = Math.fround(t + 0.00001)
  while (i > 0 && times[i] > threshold) i--
  while (i < maxStep && times[i + 1] <= threshold) i++
  return i
}

export function timeline(h: Host) {
  const clock = h.samples.map(s => s.marks.eyeTime?.x ?? s.t)
  function when(t: number) {
    const i = clock.findIndex(v => v >= t)
    if (i <= 0 || clock[i] - t > 0.05) return { t, step: Math.ceil(t * HZ), dt: 1 / 60 }
    return { t: clock[i], step: stepAt(clock[i - 1]) + 1, dt: clock[i] - clock[i - 1] }
  }
  let next = Math.fround(FIRST)
  const hits = Array.from({ length: 14 }, (_, i) => {
    const event = when(next)
    next = Math.fround(next + Math.fround(INTERVAL))
    const phase = Math.fround(i * Math.fround(2.41))
    return {
      ...event,
      i,
      x: 2.65 * Math.cos(phase),
      y: 2.4 + (Math.fround(i * Math.fround(3.86)) % 12.5),
      z: 2.65 * Math.sin(phase),
    }
  })
  // The fluid solver, volumetric renderer and particle paths share the
  // same wind and width factors. Keep impact timing in simulation seconds.
  const art = {
    funnelRadius: h.params.funnelRadius ?? 1,
    windSpeed: h.params.windSpeed ?? 1,
    cloudDensity: h.params.cloudDensity ?? 1,
    coreHeat: h.params.coreHeat ?? 1,
    cinderSize: h.params.cinderSize ?? 1,
    scarRadius: h.params.scarRadius ?? 1,
    airDistortion: h.params.airDistortion ?? 1,
  }
  return { hits, land: when(FALL), art }
}
export type Timeline = ReturnType<typeof timeline>

export const common = /* wgsl */ `
fn sq(x:f32) -> f32 { return x*x; }
fn axis(y:f32,t:f32) -> vec2f {
  let u=saturate(y/30.);
  return vec2f(-3.05*u*u+1.13*u*sin(y*.31+2.1*t), u*(1.63*cos(t*1.9-y*.216)-.96));
}
fn windClock(t:f32) -> f32 {
  let x=max(0.,t-1.81);
  return t+.4*x*x/(x+.35);
}
fn dropPath(y:f32) -> vec2f {
  let u=saturate(y/25.);
  return vec2f(-3.14,-1.29)*u*u + vec2f(.98*sin(.386*y+.97),.87*sin(.394*y+.66))*smoothstep(1.,10.,y);
}
`
