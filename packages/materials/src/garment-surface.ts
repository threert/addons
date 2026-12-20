import { Color, Matrix3, SRGBColorSpace, type Node, type Texture } from 'three/webgpu'
import {
  bitangentView,
  float,
  materialColor,
  materialNormal,
  materialRoughness,
  mix,
  mx_noise_float,
  normalView,
  smoothstep,
  step,
  tangentView,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import {
  dye,
  garmentInputs,
  garmentTextures,
  type GarmentLayer,
  type GarmentOptions,
} from './garment-textures.ts'

// Reorient the tangent-plane detail onto the already normal-mapped surface.
// A zero perturbation must preserve the exact normal produced by Three.js.
const layerNormal = wgslFn<Node[]>(`
fn trrt_garment_normal(base: vec3f, geo: vec3f, t: vec3f, b: vec3f, slope: vec2f) -> vec3f {
  if (all(slope == vec2f(0.0))) { return base; }
  let v = t * slope.x + b * slope.y;
  let sum = geo + base;
  let tilt = v - sum * (dot(v, base) / max(0.001, 1.0 + dot(geo, base)));
  return normalize(base + tilt);
}
`)

// Use the same TEXCOORD and KHR_texture_transform as the base-color atlas.
// Construct the matrix separately so the original Texture is never edited.
function atlasCoordinates(atlas: Texture) {
  const transform = new Matrix3()
  const matrix = uniform(transform).onObjectUpdate(() => {
    if (!atlas.matrixAutoUpdate) return atlas.matrix
    const { offset, repeat, rotation, center } = atlas
    return transform.setUvTransform(offset.x, offset.y, repeat.x, repeat.y, rotation, center.x, center.y)
  })
  return matrix.mul(vec3(uv(atlas.channel), 1)).xy.toVar()
}

const luminance = vec3(0.2126, 0.7152, 0.0722)

function cloth(layer: GarmentLayer, coordinates: Node<'vec2'>) {
  const tint = uniform(new Color().setHex(dye('color', layer.color), SRGBColorSpace))
  const tile = coordinates.mul(layer.repeat)
  const albedo = texture(layer.diffuseMap, tile)
  // Relative luminance keeps the scanned fibres without reintroducing the dye
  // baked into a swatch. Bias follows the actual mip at different distances.
  const local = albedo.bias(float(3.4)).rgb.dot(luminance)
  const grain = albedo.rgb.dot(luminance).add(0.014).div(local.add(0.014)).clamp(0.4, 1.85)
  const gl = texture(layer.normalMap, tile).xyz.mul(2).sub(1)
  const slope = gl.xy.div(gl.z.max(0.45))
  const roughness = texture(layer.roughnessMap, tile).r
  return { tint, grain, slope, roughness }
}

// Saturated red cloth should retain its printed value pattern when dyed blue.
// A broad tone curve lifts dark cloth while local contrast preserves seams.
function dyedSurface(rgb: Node<'vec3'>, average: Node<'vec3'>, tint: Node<'vec3'>, fibre: Node<'float'>) {
  function value(c: Node<'vec3'>) {
    return mix(c.dot(luminance), c.r.max(c.g).max(c.b), 0.47)
  }
  const v = value(rgb).max(0)
  const ratio = v.add(0.016).div(value(average).add(0.016)).clamp(0.19, 2.7)
  const light = v
    .pow(0.37)
    .mul(1.16)
    .add(0.21)
    .mul(mix(1, ratio, 0.52))
  const ink = smoothstep(1.24, 2.51, ratio).mul(smoothstep(0.25, 0.7, rgb.dot(luminance)))
  const shade = tint
    .mul(light)
    .mul(fibre)
    .mul(smoothstep(0, 0.009, v))
  return mix(shade, rgb, ink).saturate()
}

export function garmentSurface(options: GarmentOptions, map: Texture | null, color: Color) {
  const inputs = garmentInputs(options)
  const maps = garmentTextures(inputs, map)
  const coordinates = atlasCoordinates(map ?? maps.mask)
  const upper = cloth(maps.upper, coordinates)
  const lower = cloth(maps.lower, coordinates)
  const upperMix = uniform(inputs.upperMix)
  const lowerMix = uniform(inputs.lowerMix)
  const wetness = uniform(inputs.wetness)
  const detail = uniform(inputs.detail)

  // Normalize overlapping paint at atlas edges, retaining partial coverage.
  // Discard sub-half-code-value tails from mip filtering at protected edges.
  const sampled = texture(maps.mask, coordinates).rg.saturate()
  const raw = sampled.mul(step(1 / 510, sampled))
  const total = raw.x.add(raw.y)
  const coverage = total.saturate()
  const weights = raw.div(total.max(1)).mul(vec2(upperMix, lowerMix))
  const dyeAmount = weights.x.add(weights.y)
  const balance = weights.y.div(dyeAmount.max(1e-6))

  // r187's MaterialNode.COLOR includes the texture alpha when a map exists,
  // although @types/three declares materialColor as vec3 unconditionally.
  const base = (map ? (materialColor as Node as Node<'vec4'>) : vec4(materialColor, 1)).toVar()
  const average = map ? texture(map, coordinates).bias(float(2.6)).rgb.mul(uniform(color).rgb) : base.rgb
  const tint = mix(upper.tint.rgb, lower.tint.rgb, balance)
  const fibre = mix(1, mix(upper.grain, lower.grain, balance), detail)
  const dyed = dyedSurface(base.rgb, average, tint, fibre)
  const dry = mix(base.rgb, dyed, dyeAmount)
  const roughness = mix(upper.roughness, lower.roughness, balance)
  const dryRoughness = mix(materialRoughness, roughness, dyeAmount.mul(detail).mul(0.64))

  // Absorption and specular film have different onsets. Both depend on the
  // paint mask alone, so an undyed garment can still become wet.
  const stain = mx_noise_float(coordinates.mul(vec2(17, 13)))
  const fleck = mx_noise_float(coordinates.mul(115))
  const patches = stain.mul(0.88).add(fleck.mul(0.34)).add(dryRoughness.oneMinus().mul(0.18))
  const water = wetness.mul(coverage)
  const absorbed = water.mul(patches.mul(0.68).add(0.89).clamp(0.4, 1))
  const film = water.mul(smoothstep(0.03, 1.12, wetness.add(patches.mul(0.74))))
  const damp = dry.mul(absorbed.mul(0.62).oneMinus())
  const wetRoughness = dryRoughness.mul(0.3).add(0.21).sub(patches.mul(0.1)).clamp(0.18, 0.57)
  const slope = upper.slope
    .mul(weights.x)
    .add(lower.slope.mul(weights.y))
    .mul(detail)
    .mul(film.mul(0.39).oneMinus())
    .mul(1.23)
  const normalNode = layerNormal(
    materialNormal,
    normalView,
    tangentView,
    bitangentView,
    slope,
  ) as Node<'vec3'>

  return {
    inputs,
    upperMix,
    lowerMix,
    detail,
    wetness,
    absorbed,
    upperTint: upper.tint,
    lowerTint: lower.tint,
    dispose: maps.dispose,
    nodes: {
      colorNode: vec4(damp, base.a),
      normalNode,
      roughnessNode: mix(dryRoughness, wetRoughness, absorbed.mul(0.86)),
      clearcoatNode: film.mul(0.37),
      clearcoatNormalNode: materialNormal,
      clearcoatRoughnessNode: dryRoughness.mul(0.16).add(0.18).sub(patches.mul(0.115)).clamp(0.14, 0.42),
    },
  }
}
