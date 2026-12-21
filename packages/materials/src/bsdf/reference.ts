import { traceMedia, type BsdfMediumSegment } from './media.ts'
export type { BsdfMediumSegment } from './media.ts'
import { MaterialError } from '../parameters.ts'
import {
  bsdfLimits,
  hasForwardScatter,
  type BsdfLocalFrame,
  type BsdfPlan,
  type BsdfRGB as RGB,
} from './plan.ts'
import { bsdfBasis, bsdfDirection, clamp, cross, dot, rgb, type Tangent } from './frame.ts'
import type { BsdfStackValues } from './simplify-values.ts'
import { preparePoint, vector, type BsdfSample, type BsdfTextureReader } from './reference-point.ts'

export type { BsdfSample, BsdfTextureReader } from './reference-point.ts'
type Frame = BsdfLocalFrame<RGB, number>
type Surface = BsdfStackValues['base']
type Coat = Extract<BsdfStackValues['layers'][number], { kind: 'coat' }>

export interface BsdfResponse {
  /** Inverse steradians. These are allowed to exceed one at a narrow highlight. */
  readonly diffuse: RGB
  readonly specular: RGB
  readonly brdf: RGB
  /** Outgoing radiance for a unit incident directional light, including cosine. */
  readonly reflected: RGB
}
const black: RGB = Object.freeze([0, 0, 0] as const)
const white: RGB = [1, 1, 1]
const dark: BsdfResponse = Object.freeze({ diffuse: black, specular: black, brdf: black, reflected: black })
const lerp = (a: RGB, b: RGB, t: number) => rgb(i => a[i] * (1 - t) + b[i] * t)
function direction(v: RGB, at: string) {
  vector(v, 3, at)
  const length = Math.hypot(...v)
  if (!(length > 0) || !Number.isFinite(length)) throw new RangeError(at + ' requires a nonzero direction')
  return rgb(i => v[i] / length)
}

// Incident IOR is one. The algebraic form avoids cancellation for matched indices.
function refracted(cosine: number, eta: number) {
  return Math.sqrt((eta * eta - 1 + cosine * cosine) / (eta * eta))
}
function fresnel(cosine: number, eta: number) {
  if (eta === 1) return 0
  const c = refracted(cosine, eta)
  const s = (cosine - eta * c) / (cosine + eta * c)
  const p = (eta * cosine - c) / (eta * cosine + c)
  return 0.5 * (s * s + p * p)
}
function distribution(r: number, ni: number, no: number, nh: number) {
  const a2 = Math.max(0.045, r) ** 4
  const p = 1 - nh * nh + a2 * nh * nh
  const ggx = a2 / (Math.PI * p * p)
  const root = (x: number) => Math.sqrt(a2 + (1 - a2) * x * x)
  return (ggx * 0.5) / Math.max(1e-7, ni * root(no) + no * root(ni))
}

/** Height-correlated Smith visibility for two GGX widths. All vectors are
 * in the same host tangent frame. Anisotropy stretches only the brush axis. */
function brushed(r: number, frame: Frame, ni: number, no: number, wi: RGB, wo: RGB, h: RGB) {
  const n = frame.normal,
    t = frame.tangent,
    b = cross(n, t)
  const ay = Math.max(0.045, r) ** 2,
    ax = ay + (1 - ay) * frame.anisotropy ** 2
  const q = (dot(t, h) / ax) ** 2 + (dot(b, h) / ay) ** 2 + dot(n, h) ** 2
  const d = 1 / (Math.PI * ax * ay * q * q)
  const root = (v: RGB, cosine: number) => Math.hypot(ax * dot(t, v), ay * dot(b, v), cosine)
  return (0.5 * d) / Math.max(1e-7, ni * root(wo, no) + no * root(wi, ni))
}

function coatFilter(layer: Coat, view: RGB, normal: RGB, tangent?: Tangent) {
  const { frame, eta, thickness, absorption } = layer.optical
  const axis = frame ? bsdfDirection(frame.normal, normal, tangent) : normal
  const cosine = clamp(dot(axis, view))
  const length = thickness / Math.max(1e-6, refracted(cosine, eta))
  const clear = 1 - fresnel(cosine, eta)
  const w = layer.coverage
  return rgb(i => 1 - w + w * clear * Math.exp(-length * absorption[i]))
}

/** Emitted radiance is added once per visible point, independently of the
 * incident lights. Evaluate the original masks and one-way coating filters
 * at every reflection budget. */
export function prepareBsdfEmission(plan: BsdfPlan, sample: BsdfSample = {}, reader?: BsdfTextureReader) {
  const point = preparePoint(plan, sample, reader)
  return function emit(view: RGB, normal: RGB = [0, 0, 1]): RGB {
    const wo = direction(view, '/view'),
      n = direction(normal, '/normal')
    const { source, active, tangent } = point(wo, n)
    let value = source.emissive ?? black
    for (const layer of active) {
      const upper = layer.optical.emissive ?? black
      if (layer.kind === 'mix') value = lerp(value, upper, layer.coverage)
      else {
        const filter = coatFilter(layer, wo, n, tangent)
        value = rgb(i => value[i] * filter[i] + upper[i] * layer.coverage)
      }
    }
    return rgb(i => clamp(value[i], 0, bsdfLimits.emissive))
  }
}

/** Resolve a single point once. Angular sweeps can reuse this function.
 * Both input directions point away from the surface in the normal's frame.
 * This is the reflected response. Background throughput is independent of
 * the number of lights and is reported by prepareBsdfTransmission(). */
export function prepareBsdfReference(plan: BsdfPlan, sample: BsdfSample = {}, reader?: BsdfTextureReader) {
  const point = preparePoint(plan, sample, reader)
  return function evaluate(light: RGB, view: RGB, normal: RGB = [0, 0, 1]): BsdfResponse {
    const n = direction(normal, '/normal'),
      wi = direction(light, '/light'),
      wo = direction(view, '/view')
    const { base, layers, tangent } = point(wo, n)
    const directional = base.frame || layers.some(l => l.optical.frame)
    const ni = clamp(dot(n, wi)),
      no = clamp(dot(n, wo))
    if (ni <= 0 || no <= 0) return dark
    const h = direction(
      rgb(i => wi[i] + wo[i]),
      '/halfVector',
    )
    const nh = clamp(dot(n, h)),
      oh = clamp(dot(wo, h))
    const toLocal = directional ? bsdfBasis(n, tangent) : (v: RGB) => v
    const i = toLocal(wi),
      o = toLocal(wo),
      half = toLocal(h)
    function boundary({ eta, roughness, frame }: Pick<Surface, 'eta' | 'roughness' | 'frame'>) {
      const li = frame ? clamp(dot(frame.normal, i)) : ni
      const lo = frame ? clamp(dot(frame.normal, o)) : no
      const fi = fresnel(li, eta),
        fo = fresnel(lo, eta)
      // Bound each projected cosine by both the geometric and shading horizon.
      // Multiplying the incident and outgoing factors preserves reciprocity.
      const projected = frame ? Math.min(1, li / ni) * Math.min(1, lo / no) : 1
      const dv =
        projected *
        (frame ? brushed(roughness, frame, li, lo, i, o, half) : distribution(roughness, ni, no, nh))
      // A reciprocal per-direction budget. The transmitted substrate never
      // gets to reuse the energy allocated to reflection at either interface.
      return {
        dv,
        li,
        lo,
        projected,
        reflection: dv * Math.min(fi, fo, fresnel(oh, eta)),
        through: (1 - fi) * (1 - fo),
      }
    }
    function material(s: Surface) {
      const { color, metalness, metalColor = color } = s
      const { dv, reflection, through, projected } = boundary(s)
      const diffuse = rgb(i => (color[i] * (1 - metalness) * through * projected) / Math.PI)
      const schlick = (1 - oh) ** 5
      const specular = rgb(
        i => reflection * (1 - metalness) + dv * metalness * (metalColor[i] + (1 - metalColor[i]) * schlick),
      )
      return { diffuse, specular }
    }
    let { diffuse, specular } = material(base)
    for (const layer of layers) {
      const weight = layer.coverage
      if (layer.kind === 'mix') {
        const upper = material(layer.optical)
        diffuse = lerp(diffuse, upper.diffuse, weight)
        specular = lerp(specular, upper.specular, weight)
      } else {
        const { eta, thickness, absorption } = layer.optical
        const { reflection, through, li, lo } = boundary(layer.optical)
        const distance =
          thickness * (1 / Math.max(1e-6, refracted(li, eta)) + 1 / Math.max(1e-6, refracted(lo, eta)))
        const transmittance = rgb(i => 1 - weight + weight * through * Math.exp(-absorption[i] * distance))
        diffuse = rgb(i => diffuse[i] * transmittance[i])
        specular = rgb(i => specular[i] * transmittance[i] + weight * reflection)
      }
    }
    const brdf = rgb(i => diffuse[i] + specular[i])
    return { diffuse, specular, brdf, reflected: rgb(i => ni * brdf[i]) }
  }
}

export function evaluateBsdf(
  plan: BsdfPlan,
  light: RGB,
  view: RGB,
  normal: RGB = [0, 0, 1],
  sample: BsdfSample = {},
  reader?: BsdfTextureReader,
) {
  return prepareBsdfReference(plan, sample, reader)(light, view, normal)
}

export interface BsdfRefractedRay {
  readonly channel: 'rgb' | 'r' | 'g' | 'b'
  readonly ior: number
  /** World displacement from entry to exit, before camera projection. */
  readonly offset: RGB
  /** Total geometric path length across the substrate and all media. */
  readonly length: number
  readonly segments?: readonly BsdfMediumSegment[]
  /** Multiply by log2(viewport width in pixels) to get the requested mip. */
  readonly lodFactor: number
  readonly scatteredLodFactor?: number
}
export interface BsdfTransmissionResponse {
  /** Response to a unit white background after all interfaces and absorption. */
  readonly transmittance: RGB
  /** For a layered medium, sum the direct and scattered samples weighted by these factors. */
  readonly direct?: RGB
  readonly scattered?: RGB
  /** One or three shader sampling locations, empty for an opaque variant. */
  readonly rays: readonly BsdfRefractedRay[]
}

/** Resolve the background path separately from the front-lit BRDF. View and
 * normal are world directions. Scale contains lengths of the model matrix
 * columns, matching Three's local-thickness approximation. */
export function prepareBsdfTransmission(plan: BsdfPlan, sample: BsdfSample = {}, reader?: BsdfTextureReader) {
  const point = preparePoint(plan, sample, reader)
  return function transmit(view: RGB, normal: RGB = [0, 0, 1], scale: RGB = white): BsdfTransmissionResponse {
    const wo = direction(view, '/view'),
      n = direction(normal, '/normal')
    vector(scale, 3, '/scale')
    if (scale.some(x => x < 0)) {
      throw new MaterialError(
        'INVALID_BSDF_SAMPLE',
        '/scale',
        scale,
        'nonnegative',
        'Model axis lengths must be nonnegative.',
      )
    }
    const { base, layers, volume, tangent } = point(wo, n)
    if (!volume) return { transmittance: black, rays: [] }
    const toHost = (s: { frame?: Frame }) => (s.frame ? bsdfDirection(s.frame.normal, n, tangent) : n)
    const geo = clamp(dot(n, wo)),
      axis = toHost(volume.base),
      mu = clamp(dot(axis, wo))
    const projected = geo > 0 ? Math.min(1, mu / geo) : 0
    const { amount, thickness, attenuationColor, attenuationDistance: distance, dispersion } = volume
    const { eta, roughness } = volume.base
    const power = (1 - volume.base.metalness) * amount * (1 - fresnel(mu, eta)) * projected
    let value = rgb(i => volume.base.color[i] * power)
    function exit(remaining: BsdfStackValues['layers']) {
      for (const layer of remaining) {
        const w = layer.coverage
        if (layer.kind === 'mix') value = rgb(i => value[i] * (1 - w))
        else {
          const filter = coatFilter(layer, wo, n, tangent)
          value = rgb(i => value[i] * filter[i])
        }
      }
    }
    if (volume.merged.length) {
      exit(volume.merged)
      const fitted = clamp(dot(toHost(base), wo))
      const visible = geo > 0 ? Math.min(1, fitted / geo) : 0
      const capacity = (1 - base.metalness) * (1 - fresnel(fitted, base.eta))
      value = rgb(i => Math.min(value[i], 1 - visible + visible * (1 - base.color[i]) * capacity))
    }
    exit(layers)
    const { media } = volume
    const scatter = hasForwardScatter(plan.base.media)
    function trace(ior: number, channel: BsdfRefractedRay['channel']) {
      const cosT = refracted(mu, ior)
      const ray = rgb(i => (mu > 0 ? axis[i] * (mu / ior - cosT) - wo[i] / ior : -wo[i]))
      const unit = direction(ray, '/ray')
      const offset = rgb(i => unit[i] * thickness * scale[i])
      const length = Math.hypot(...offset)
      const lodFactor = roughness * clamp(2 * (ior - 1))
      const optical = media && traceMedia(media, axis, wo, mu, ior, offset, length)
      return {
        substrateLength: length,
        optical,
        ray: {
          channel,
          ior,
          lodFactor,
          offset: optical?.offset ?? offset,
          length: optical?.length ?? length,
          ...(optical && { segments: optical.segments }),
          ...(scatter && { scatteredLodFactor: Math.max(0.5, lodFactor) }),
        },
      }
    }
    const delta = (eta - 1) * (dispersion ?? 0) * 0.025
    const paths =
      dispersion === undefined
        ? [trace(eta, 'rgb')]
        : [trace(eta - delta, 'r'), trace(eta, 'g'), trace(eta + delta, 'b')]
    const rays = paths.map(path => path.ray)
    const path = (i: number) => paths[i] ?? paths[0]
    const transmittance = rgb(i => {
      const length = path(i).substrateLength
      if (distance === 0 || length === 0) return value[i]
      const ratio = Math.min(1e20, length / Math.max(1e-20, distance))
      const a = attenuationColor[i]
      return a > 0 ? value[i] * Math.exp(Math.log(Math.max(1e-30, a)) * ratio) : 0
    })
    if (!media) return { rays, transmittance }
    const total = rgb(i => transmittance[i] * path(i).optical!.total[i])
    const direct = rgb(i => transmittance[i] * path(i).optical!.direct[i])
    return { rays, transmittance: total, direct, scattered: rgb(i => Math.max(0, total[i] - direct[i])) }
  }
}
