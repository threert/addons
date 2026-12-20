import * as T from 'three/webgpu'
import { check } from '../gpu-pool/audit.ts'

export const weave = [128, 80, 180, 255, 176, 142, 38, 255]
export const silk = [22, 140, 211, 255, 20, 55, 99, 255]
export const motif = [64, 0, 0, 112, 224, 0, 0, 218]
export const inverse = [255, 0, 0, 255, 0, 0, 0, 170]

export function tile(values: number[], space: T.ColorSpace) {
  const map = new T.DataTexture(Uint8Array.from(values), 2, 1)
  map.colorSpace = space
  map.magFilter = map.minFilter = T.NearestFilter
  map.generateMipmaps = false
  map.needsUpdate = true
  return map
}
export function difference(a: Uint8Array, b: Uint8Array) {
  let changed = 0,
    left = 0,
    right = 0,
    peak = 0
  for (let i = 0; i < a.length; i += 4) {
    let d = 0
    for (let j = 0; j < 4; j++) d = Math.max(d, Math.abs(a[i + j] - b[i + j]))
    if (d > 0) {
      changed++
      if ((i / 4) % 256 < 128) left++
      else right++
    }
    peak = Math.max(peak, d)
  }
  return { changed, left, right, peak }
}
export function readPipelines() {
  const device = GPUDevice.prototype,
    buffer = GPUBuffer.prototype
  const sync = device.createRenderPipeline,
    async = device.createRenderPipelineAsync,
    read = buffer.mapAsync
  const counts = { pipelines: 0, productionMaps: 0, verificationMaps: 0 }
  let verifying = false
  device.createRenderPipeline = function (...args) {
    counts.pipelines++
    return sync.apply(this, args)
  }
  device.createRenderPipelineAsync = function (...args) {
    counts.pipelines++
    return async.apply(this, args)
  }
  buffer.mapAsync = function (...args) {
    if (verifying) counts.verificationMaps++
    else counts.productionMaps++
    return read.apply(this, args)
  }
  return {
    counts,
    async pixels(renderer: T.WebGPURenderer, target: T.RenderTarget) {
      verifying = true
      try {
        const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 256, 256)
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      } finally {
        verifying = false
      }
    },
    restore() {
      device.createRenderPipeline = sync
      device.createRenderPipelineAsync = async
      buffer.mapAsync = read
    },
  }
}

function linear(code: number) {
  const c = code / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
export interface Paint {
  color: [number, number, number]
  strength: number
}

/** Independent linear-light reference for the two texels in each sprite.
 * Avoid the edge and the U=0.5 transition when checking quantized pixels. */
export function compare(pixels: Uint8Array, paints: Paint[], age: number, base: number[], mask: number[]) {
  let peak = 0,
    components = 0
  for (let sprite = 0; sprite < 2; sprite++)
    for (let texel = 0; texel < 2; texel++) {
      const { color, strength } = paints[sprite]
      const offset = 4 * texel,
        t = (mask[offset] / 255) * strength,
        h = texel === 0 ? age : 0
      const expected = color.map((tone, i) => {
        const ink = (1 - t) * linear(base[offset + i]) + t * tone * 0.5
        return Math.round(255 * ((1 - h) * ink + h * tone))
      })
      expected.push(mask[offset + 3])
      for (let y = 92; y < 164; y += 4)
        for (let x = 24; x <= 52; x += 4) {
          const p = (y * 256 + sprite * 128 + x + texel * 52) * 4
          const actual = Array.from(pixels.subarray(p, p + 4))
          for (const i of [0, 1, 2, 3]) {
            const error = Math.abs(expected[i] - actual[i])
            peak = Math.max(peak, error)
            components++
            check(
              error <= 2,
              'Linear reference drift ' + JSON.stringify({ sprite, texel, age, expected, actual, x, y }),
            )
          }
        }
    }
  return { components, peak }
}
