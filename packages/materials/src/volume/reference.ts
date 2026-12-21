import {
  resolveVolume,
  volumeBounds,
  type VolumeBounds,
  type VolumeSettings,
  type VolumeVector,
} from './profile.ts'

type RGB = [number, number, number]
export type VolumeRGBA = readonly [number, number, number, number]

export interface VolumeRay {
  readonly origin: VolumeVector
  /** Normalized before intersection. */
  readonly direction: VolumeVector
  /** Distances along the ray in metres. Supply the opaque cutoff as far. */
  readonly near?: number
  readonly far?: number
}

export interface VolumeEvaluation {
  /** Premultiplied linear radiance and opacity. Emission can survive zero opacity. */
  readonly rgba: VolumeRGBA
  /** Actual number of field samples including secondary rays. */
  readonly samples: number
}

const axes: readonly VolumeVector[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [-1, 0, 0],
  [0, -1, 0],
  [0, 0, -1],
]
const saturate = (x: number) => Math.max(0, Math.min(1, x))
const finite3 = (v: readonly number[]) =>
  Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])
const dot = (a: VolumeVector, b: VolumeVector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (v: VolumeVector, length = Math.hypot(...v)): RGB => [
  v[0] / length,
  v[1] / length,
  v[2] / length,
]
const along = (p: VolumeVector, d: VolumeVector, t: number): RGB => [
  p[0] + t * d[0],
  p[1] + t * d[1],
  p[2] + t * d[2],
]
function add(out: RGB, rgb: VolumeVector, weight: number) {
  for (let c = 0; c < 3; c++) out[c] += rgb[c] * weight
}
function segment(sigma: number, length: number) {
  return sigma === 0 ? length : -Math.expm1(-sigma * length) / sigma
}

function intersect(
  box: VolumeBounds,
  origin: VolumeVector,
  direction: VolumeVector,
  near = 0,
  far = Infinity,
) {
  for (let i = 0; i < 3; i++) {
    if (Math.abs(direction[i]) < 1e-12) {
      if (origin[i] < box.min[i] || origin[i] > box.max[i]) return { near, far: 0 }
    } else {
      const a = (box.min[i] - origin[i]) / direction[i],
        b = (box.max[i] - origin[i]) / direction[i]
      near = Math.max(near, Math.min(a, b))
      far = Math.min(far, Math.max(a, b))
    }
  }
  return { near, far }
}

/** Double-precision midpoint reference for a single ray. The callback reads
 * density, heat, emissive tracer and solid fraction at normalized box coordinates.
 * The six axis directions estimate one scattering event from emission only.
 * Scene depth clips the camera segment. Solid fractions suppress the local
 * medium on all paths. They do not cast opaque geometry shadows. */
export function evaluateVolume(
  ray: VolumeRay,
  bounds: VolumeBounds,
  settings: VolumeSettings,
  sample: (uvw: VolumeVector) => VolumeRGBA,
): VolumeEvaluation {
  const box = volumeBounds(bounds)
  const p = resolveVolume(settings)
  const { origin, near = 0, far = Infinity } = ray
  const length = Math.hypot(...ray.direction)
  if (
    origin.length !== 3 ||
    !finite3(origin) ||
    ray.direction.length !== 3 ||
    !finite3(ray.direction) ||
    !(length > 0 && Number.isFinite(length)) ||
    !Number.isFinite(near) ||
    typeof far !== 'number' ||
    !(near >= 0 && far >= near)
  ) {
    throw new RangeError('Expected a finite ray with nonzero direction and 0 <= near <= far')
  }
  const direction = unit(ray.direction, length)
  const hit = intersect(box, origin, direction, near, far)
  if (hit.far <= hit.near) return { rgba: [0, 0, 0, 0], samples: 0 }
  const ds = (hit.far - hit.near) / p.steps
  let samples = 0
  function cell(q: VolumeVector) {
    const uv = (i: number) => saturate((q[i] - box.min[i]) / (box.max[i] - box.min[i]))
    const value = sample([uv(0), uv(1), uv(2)])
    samples++
    if (value.length !== 4 || !finite3(value) || !Number.isFinite(value[3]))
      throw new TypeError('Expected four finite volume channels')
    const open = 1 - saturate(value[3])
    const rho = Math.max(0, value[0]) * p.densityScale * open
    return {
      sigma: rho * p.extinction,
      rho,
      tracer: Math.max(0, value[2]) * open,
      hot: saturate(value[1] * p.temperatureScale),
    }
  }
  function emit(out: RGB, s: ReturnType<typeof cell>, scale: number) {
    add(out, p.emission, scale * s.rho)
    add(out, p.flame, scale * s.tracer * (1 - s.hot))
    add(out, p.hot, scale * s.tracer * s.hot)
  }
  function phase(toward: VolumeVector) {
    const g = p.anisotropy,
      cosine = Math.max(-1, Math.min(1, dot(direction, toward)))
    return (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * cosine) ** 1.5)
  }
  const sun = unit(p.lightDirection)
  const sunPhase = phase(sun)
  const weights = axes.map(phase)
  const weight = weights.reduce((a, b) => a + b, 0)
  const casts = dot(p.lightColor, p.albedo) > 0 && p.shadowSteps > 0
  const point = dot(p.pointIntensity, p.albedo) > 0
  const scatter = dot(p.albedo, p.albedo) > 0 && p.emissionSteps > 0
  function probe(q: VolumeVector, toward: VolumeVector, steps: number, limit = Infinity, incoming?: RGB) {
    if (steps === 0 || limit === 0) return 1
    const reach = Math.max(0, intersect(box, q, toward, 0, limit).far)
    const stride = reach / steps
    let depth = 0
    for (let j = 0; j < steps; j++) {
      const s = cell(along(q, toward, stride * (j + 0.5)))
      if (incoming) emit(incoming, s, Math.exp(-depth) * segment(s.sigma, stride))
      depth += s.sigma * stride
      if (depth > 80) break
    }
    return Math.exp(-depth)
  }

  const radiance: RGB = [0, 0, 0]
  let opticalDepth = 0
  for (let i = 0; i < p.steps; i++) {
    const q = along(origin, direction, hit.near + (i + 0.5) * ds)
    const s = cell(q)
    const k = Math.exp(-opticalDepth) * segment(s.sigma, ds)
    emit(radiance, s, k)
    if (s.sigma > 0) {
      const light: RGB = [...p.ambient]
      const sunlight = casts ? probe(q, sun, p.shadowSteps) : 1
      add(light, p.lightColor, sunlight * sunPhase)
      if (point) {
        const delta = along(p.pointPosition, q, -1)
        const d = Math.hypot(...delta)
        const toward = unit(delta, Math.max(1e-12, d))
        const visibility = probe(q, toward, p.pointShadowSteps, d)
        const blend = saturate(d / p.pointRadius)
        const angular = (1 - blend) / (4 * Math.PI) + blend * phase(toward)
        add(light, p.pointIntensity, (angular * visibility) / Math.max(d, p.pointRadius) ** 2)
      }
      if (scatter) {
        for (let a = 0; a < axes.length; a++) {
          const incoming: RGB = [0, 0, 0]
          probe(q, axes[a], p.emissionSteps, Infinity, incoming)
          add(light, incoming, weights[a] / weight)
        }
      }
      for (let c = 0; c < 3; c++) radiance[c] += k * s.sigma * p.albedo[c] * light[c]
    }
    opticalDepth += s.sigma * ds
    if (opticalDepth > 80) break
  }
  return { rgba: [...radiance, -Math.expm1(-opticalDepth)], samples }
}
