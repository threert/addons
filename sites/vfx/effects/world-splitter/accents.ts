import * as T from 'three/webgpu'
import type { Frame } from '../../stage/cast.ts'
import { hit, eruption } from './geometry.ts'
import { bell, clamp, grip, smooth, type Cast } from './cast.ts'
import type { Sheet, Basis } from './sheets.ts'

export const sparks = [22, 46, 80, 128, 196, 300]
const sparkTime = (i: number) => 191 / 30 + 0.049 * i

function screen(p: T.Vector3, camera: T.PerspectiveCamera) {
  const q = p.clone().project(camera)
  return q.set(0.5 + 0.5 * q.x, 0.5 - 0.5 * q.y, q.z)
}

export function accents(
  t: number,
  f: Frame,
  c: Cast,
  face: Basis,
  cam: T.Vector3,
  fov: number,
  ink: Sheet,
  points: Sheet[],
  filter: Sheet,
  inkFlash: number,
) {
  const camera = f.camera
  const s = (a: number, b: number) => smooth(a, b, t)
  const flash =
    0.97 * s(24.5 / 30, 26.4 / 30) * (1 - s(31.05 / 30, 32.6 / 30)) +
    0.84 * bell(t, 81.2 / 30, 0.067) +
    0.48 * bell(t, 168.9 / 30, 0.048) +
    0.47 * bell(t, hit - 0.007, 0.032) +
    0.78 * bell(t, 202.6 / 30, 0.057)
  if (flash > 0.001) {
    const delta = grip(f).clone().sub(cam)
    const span = 2 * Math.max(0.01, delta.dot(face[2])) * Math.tan((fov * Math.PI) / 360)
    const uv = ink.aux.value
    // The drawing is authored while the source lens is 4:3. The render target
    // switches to the widescreen shot after the material has been set.
    const artAspect = 4 / 3
    if (f.source) uv.set(0.5 + delta.dot(face[0]) / (span * artAspect), 0.5 + delta.dot(face[1]) / span, 0)
    else {
      uv.copy(screen(grip(f), camera))
      uv.y = 1 - uv.y
    }
    ink.set(cam, face, 1, 1, 1, 10, t * 30, flash * inkFlash, artAspect)
  }
  const glint = new T.Vector3()
  let total = 0
  for (let i = 0; i < sparks.length; i++) {
    const z = sparks[i],
      dt = t - sparkTime(i)
    const intensity = smooth(-0.02, 0.013, dt) * (1 - smooth(0.073, 0.218, dt))
    if (intensity <= 0) continue
    const d = (z + 12) * (0.36 + 0.165 * smooth(-0.01, 0.09, dt))
    const p = c.B((i % 2 === 0 ? 1 : -1) * (0.011 + 0.036 * i) * z, 1 + (0.018 + 0.048 * (i % 3)) * z, z)
    points[i].set(p, face, d, d, d, 12, t, intensity, i % 2)
    const weight = intensity / z
    glint.addScaledVector(p, weight)
    total += weight
  }
  let exposure = 0,
    pull = 0
  const center = new T.Vector3(0.5, 0.5, 0)
  if (t >= sparkTime(0) - 0.05 && t < eruption) {
    const frame = t * 30
    const black = 0.86 * bell(frame, 192.55, 1.28) + 1.18 * bell(frame, 200.18, 1.48)
    const paper = 1.09 * bell(frame, 196.67, 1.17)
    const end = 1 - smooth(201.35, 202.94, frame)
    pull =
      smooth(190.25, 192.65, frame) *
      (0.45 + 0.22 * smooth(193, 198, frame) + 0.33 * bell(frame, 200.45, 1.91)) *
      end
    exposure = clamp(black - paper, -1, 1) * end * inkFlash
    const at = total > 0.00001 ? glint.multiplyScalar(1 / total) : c.B(0, 0, 60)
    center.copy(screen(at.lerp(c.B(0, 7, 135), 0.36), camera)).clampScalar(0.17, 0.83)
  }
  let strength = 0
  const optics = filter.optics.value
  optics.set(0.5, 0.5, 0, 0)
  for (const [when, power, span, z] of [
    [25 / 30, 0.042, 0.084, 0],
    [4.025, 0.036, 0.084, 0],
    [4.2, (0.018 * 0.5) / 0.62, 0.09, 0],
    [hit, 0.053, 0.082, 8],
    [eruption, 0.105, 0.16, 30],
  ]) {
    const dt = 2 * (t - when + 1 / 60)
    if (dt < 1 / 30 || dt > span) continue
    const pulse = power * (1 - dt / span) ** 2
    if (pulse <= strength) continue
    strength = pulse
    const p = screen(z > 0 ? c.B(0, 0, z) : grip(c.sample(when - 1 / 60)), camera).clampScalar(-0.5, 1.5)
    optics.set(p.x, p.y, strength, 0)
  }
  const air = filter.air?.update(t, f, c)
  if (air || Math.abs(exposure) + pull + strength > 0.0001) {
    filter.set(cam, face, 1, 1, 1, 0, 0, 1)
    filter.ctl.value.set(center.x, center.y, exposure, pull)
  }
}
