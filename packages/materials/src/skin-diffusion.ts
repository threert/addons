import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat } from 'three/webgpu'

// The centre column is exactly N·L = 0. Extra rows near zero curvature preserve
// low-frequency shading on large forms. Signed half floats hold the small correction.
export const diffusionWidth = 257
export const diffusionHeight = 65

/** Average max(a + b cos(phi), 0) over a full azimuth, for b >= 0. */
function ringAverage(a: number, b: number) {
  if (a >= b) return a
  if (a <= -b) return 0
  return (a * Math.acos(-a / b) + Math.sqrt(b * b - a * a)) / Math.PI
}

/**
 * Approximate the neighbourhood by a sphere of radius 1 / |mean curvature|.
 * For each geodesic ring, integrate the clamped light cosine over its azimuth
 * analytically. Midpoint quadrature only remains along the radial direction.
 * The RGB Gaussian widths are artistic ratios, not measured optical properties.
 */
function integrate() {
  const data = new Uint16Array(diffusionWidth * diffusionHeight * 4)
  const steps = 96
  const cosines = new Float64Array(steps)
  const sines = new Float64Array(steps)
  const weights = [1, 0.42, 0.22].map(width => ({ width, samples: new Float64Array(steps) }))
  for (let y = 1; y < diffusionHeight; y++) {
    const spread = (y / (diffusionHeight - 1)) ** 2
    const extent = Math.min(4, Math.PI / spread)
    for (let i = 0; i < steps; i++) {
      const angle = (spread * extent * (i + 0.5)) / steps
      cosines[i] = Math.cos(angle)
      sines[i] = Math.sin(angle)
    }
    // sin(angle) is the spherical area factor. Normalising each colour channel
    // separately preserves constant illumination even when the kernel is truncated.
    for (const { width, samples } of weights) {
      let total = 0
      for (let i = 0; i < steps; i++) {
        const r = (extent * (i + 0.5)) / steps / width
        samples[i] = Math.exp(-0.5 * r * r) * sines[i]
        total += samples[i]
      }
      for (let i = 0; i < steps; i++) samples[i] /= total
    }
    const [red, green, blue] = weights
    for (let x = 0; x < diffusionWidth; x++) {
      const mu = (2 * x) / (diffusionWidth - 1) - 1
      const tangent = Math.sqrt(1 - mu * mu)
      const lambert = Math.max(mu, 0)
      let r = 0,
        g = 0,
        b = 0
      for (let i = 0; i < steps; i++) {
        const correction = ringAverage(mu * cosines[i], tangent * sines[i]) - lambert
        r += red.samples[i] * correction
        g += green.samples[i] * correction
        b += blue.samples[i] * correction
      }
      const offset = (y * diffusionWidth + x) * 4
      data[offset] = DataUtils.toHalfFloat(r)
      data[offset + 1] = DataUtils.toHalfFloat(g)
      data[offset + 2] = DataUtils.toHalfFloat(b)
    }
  }
  // Row zero stays identically zero. Both flat geometry and zero radius use it.
  return data
}

// Keep one lazy 133,640-byte mathematical table across editor reopens. No GPU
// resource or live texture survives the last release. A private copy also keeps
// changes to a disposed DataTexture from propagating to a later material.
let coefficients: ReturnType<typeof integrate> | undefined
function makeTexture() {
  const lut = new DataTexture(
    (coefficients ??= integrate()).slice(),
    diffusionWidth,
    diffusionHeight,
    RGBAFormat,
    HalfFloatType,
  )
  lut.name = 'SkinMaterial@1 / RGB diffuse correction'
  lut.minFilter = lut.magFilter = LinearFilter
  lut.needsUpdate = true
  return lut
}

let shared: { texture: DataTexture; users: number } | undefined

/** Acquire once on first lighting setup. Each material returns its own reference on disposal. */
export function acquireSkinDiffusion() {
  const entry = (shared ??= { texture: makeTexture(), users: 0 })
  entry.users++
  let released = false
  return {
    texture: entry.texture,
    release() {
      if (released) return
      released = true
      if (--entry.users === 0) {
        shared = undefined
        entry.texture.dispose()
      }
    },
  }
}
