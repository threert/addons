import { abs, float, smoothstep, uv } from 'three/tsl'

// The quad geometry supplies a signed [-1,1] UV. These are scalar coverage
// functions, independent of particle time, scene lights and ray participation.
export function streakProfile() {
  const p = uv()
  const line = p.y.abs().oneMinus().saturate()
  return line
    .mul(line)
    .mul(smoothstep(0, 0.22, p.x.abs().oneMinus()))
    .mul(p.x.mul(0.35).add(0.65))
}

export function rippleProfile(thickness: number) {
  const q = uv(),
    r = q.length()
  const w = float(thickness)
  const primary = smoothstep(0, w, abs(r.sub(0.88))).oneMinus()
  const secondary = smoothstep(0, w.mul(0.8), abs(r.sub(0.65))).oneMinus()
  const reflection = q.y.abs().mul(0.65).add(0.35)
  return primary.add(secondary.mul(0.33)).mul(reflection)
}
