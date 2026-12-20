import * as T from 'three/webgpu'
import { tiers } from './shield.ts'
import { side, type Host, type Picture } from './studio.ts'

/** CPU transmission of a smooth dielectric interface and one absorbing path.
 * Compute the expected attenuation directly from the angle and index of refraction. */
export function smoothInterface(angle: number, eta: number) {
  const mu = Math.cos(angle)
  const out = Math.sqrt(1 - (1 - mu * mu) / (eta * eta))
  const rs = (mu - eta * out) / (mu + eta * out),
    rp = (eta * mu - out) / (eta * mu + out)
  return 1 - (rs * rs + rp * rp) / 2
}

function center(image: Picture) {
  const i = 4 * ((side * side) / 2 + side / 2)
  return Array.from(image.slice(i, i + 3))
}

export async function energy({ camera, pipeline, shield, target, read }: Host) {
  const scene = new T.Scene()
  const geo = new T.PlaneGeometry(3, 3)
  const unlit = new T.MeshBasicMaterial()
  const card = new T.Mesh(geo, unlit),
    pane = new T.Mesh(geo, shield.materials[3])
  card.position.z = -2
  scene.add(card, pane)
  const c = shield.controls
  const values = [
    c.bevel,
    c.metal,
    c.film,
    c.dispersion,
    c.roughness,
    c.attenuationDistance,
    c.thickness,
    c.ior,
    c.transmission,
  ]
  const defaults = values.map(input => input.value)
  const color = c.attenuationColor.value.clone()
  const env = new T.DataTexture(new Uint8Array(128 * 64 * 4).fill(255), 128, 64)
  env.mapping = T.EquirectangularReflectionMapping
  env.colorSpace = T.LinearSRGBColorSpace
  env.needsUpdate = true
  const frame = { camera, scene, target }
  function draw() {
    pipeline.render(frame)
    return read()
  }
  try {
    c.bevel.value = c.metal.value = c.film.value = c.dispersion.value = 0
    c.roughness.value = 0.08
    c.attenuationDistance.value = 0.8
    c.attenuationColor.value.set(0.5, 0.25, 0.875)
    c.thickness.value = 0.4
    c.ior.value = 1.5
    const channels = c.attenuationColor.value.toArray()
    const tests = []
    let maxError = 0,
      peak = 0
    for (const cap of tiers) {
      pane.material = shield.materials[cap]
      for (const [angle, amount, scale] of [
        [0, 1, 1],
        [0.48, 1, 1],
        [1.1, 1, 1],
        [0.48, 0.4, 1.45],
        [0.48, 0, 1],
      ]) {
        c.transmission.value = amount
        pane.scale.setScalar(scale)
        pane.rotation.y = angle
        unlit.color.setRGB(0, 0, 0)
        const black = center(await draw())
        unlit.color.setRGB(1, 1, 1)
        const white = center(await draw())
        const observed = white.map((x, i) => x - black[i])
        const expected = [0.85, 0.96, 1].map(
          (x, i) => x * amount * smoothInterface(angle, 1.5) * channels[i] ** (0.5 * scale),
        )
        const error = Math.max(...observed.map((x, i) => Math.abs(x - expected[i])))
        maxError = Math.max(maxError, error)
        peak = Math.max(peak, ...observed)
        tests.push({ cap, angle, amount, scale, observed, expected, error })
      }
    }
    // The same dome and backdrop have unit radiance. No incident direct
    // lights. This also catches accidental extra additions per light.
    scene.environment = env
    c.attenuationColor.value.set(1, 1, 1)
    c.transmission.value = 1
    c.metal.value = 1
    c.film.value = 1
    pane.rotation.y = 0
    const furnace = []
    for (const cap of tiers) {
      pane.material = shield.materials[cap]
      const white = await draw()
      let min = Infinity,
        max = 0,
        average = 0
      for (let i = 0; i < white.length; i += 4)
        for (let k = 0; k < 3; k++) {
          const v = white[i + k]
          min = Math.min(min, v)
          max = Math.max(max, v)
          average += v
        }
      furnace.push({ cap, min, max, mean: average / (side * side * 3) })
    }
    return { tests, maxError, peak, furnace }
  } finally {
    values.forEach((input, i) => (input.value = defaults[i]))
    c.attenuationColor.value.copy(color)
    scene.environment = null
    scene.clear()
    unlit.dispose()
    geo.dispose()
    env.dispose()
  }
}
