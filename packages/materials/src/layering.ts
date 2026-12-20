import {
  Color,
  ConstNode,
  MeshPhysicalMaterial,
  type MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  NoColorSpace,
  TangentSpaceNormalMap,
  Vector3,
  type Node,
  type Texture,
} from 'three/webgpu'
import {
  diffuseColor,
  float,
  materialClearcoat,
  materialClearcoatNormal,
  materialClearcoatRoughness,
  materialColor,
  materialEmissive,
  materialIridescence,
  materialIridescenceThickness,
  materialMetalness,
  materialNormal,
  materialRoughness,
  materialSheen,
  materialSheenRoughness,
  metalness,
  mix,
  normalMap,
  normalView,
  specularColor,
  specularColorBlended,
  specularF90,
  texture,
  uniform,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import { iridescenceThicknessBounds } from './composition/types.ts'
import { physicalControl } from './composition/physical.ts'
import { declaredType } from './program-inputs.ts'
import {
  disabled,
  installPhysical,
  mixScalar,
  physicalChannels,
  PhysicalSurfaceMaterial,
  type PhysicalChannels,
} from './composition/physical-tsl.ts'

type Scalar = Node<'float'>
type Vector = Node<'vec3'>
type Tint = Vector | Node<'color'> | string
export type Mask = Scalar | number
/** Linear, unlit PBR attributes. Both normals are in view space. */
export interface Surface extends PhysicalChannels {
  readonly color: Vector
  readonly normal: Vector
  readonly roughness: Scalar
  readonly metalness: Scalar
  readonly emissive: Vector
  readonly clearcoat: Scalar
  readonly clearcoatNormal: Vector
  readonly clearcoatRoughness: Scalar
  readonly iridescence: Scalar
  readonly iridescenceThickness: Scalar
  readonly sheenColor: Vector
  readonly sheenRoughness: Scalar
  /** Dielectric reflectance for the standard model only. */
  readonly dielectricF0: Scalar
}
/** Missing fields leave the lower surface untouched. Hex colors use sRGB. */
export interface SurfaceLayer {
  color?: Tint
  normal?: Vector
  roughness?: Mask
  metalness?: Mask
  emissive?: Tint
  clearcoat?: Mask
  clearcoatNormal?: Vector
  clearcoatRoughness?: Mask
  iridescence?: Mask
  /** Absolute film thickness in nanometres, independent of layer coverage. */
  iridescenceThickness?: Scalar | number
  /** Linear sheen RGB includes intensity, matching Three's sheenNode. */
  sheenColor?: Tint
  sheenRoughness?: Mask
  transmission?: Mask
  /** Local mesh units. Zero is a thin sheet. */
  thickness?: Scalar | number
  /** Transmittance of white light after one attenuation distance. */
  attenuationColor?: Tint
  /** World units. Zero represents infinite distance (no absorption). */
  attenuationDistance?: Scalar | number
  ior?: Scalar | number
  dispersion?: Mask
  anisotropy?: Mask
  /** Tangent-space angle in radians, from the tangent towards the bitangent. */
  anisotropyRotation?: Scalar | number
  /** Fraction of the diffuse response sent to the opposite face. */
  thinTransmission?: Mask
  /** Optional spatial mask, independent of overall layer coverage. */
  thinMask?: Mask
  /** Linear transmittance through one millimetre at normal incidence. */
  thinColor?: Tint
  /** Physical thickness in millimetres, independent of the mesh scale. */
  thinThickness?: Scalar | number
  dielectricF0?: Mask
}
export type SurfaceProgram = (base: Surface) => Surface

// Three enables each lighting feature when its primary node is non-null.
// Share disabled constants so explicit zeros also stay off through a mask.
const noSheen = vec3(0)
type Optics = PhysicalChannels &
  Pick<Surface, 'iridescence' | 'iridescenceThickness' | 'sheenColor' | 'sheenRoughness'>
export function surfaceOptics(host?: MeshPhysicalNodeMaterial): Optics {
  return {
    ...physicalChannels(host),
    iridescence: host?.iridescence ? materialIridescence : disabled,
    iridescenceThickness: materialIridescenceThickness,
    sheenColor: host?.sheen ? materialSheen : noSheen,
    sheenRoughness: materialSheenRoughness,
  }
}
export function installOptics(material: MeshPhysicalNodeMaterial, base: Optics, out: Optics) {
  installPhysical(material, base, out)
  material.iridescenceNode = out.iridescence === base.iridescence ? null : out.iridescence
  material.iridescenceThicknessNode =
    material.useIridescence && out.iridescenceThickness !== base.iridescenceThickness
      ? out.iridescenceThickness
      : null
  material.sheenNode = out.sheenColor === base.sheenColor ? null : out.sheenColor
  // The native map accessor applies this floor. Custom nodes bypass it.
  material.sheenRoughnessNode =
    material.useSheen && out.sheenRoughness !== base.sheenRoughness ? out.sheenRoughness.max(0.0001) : null
}

function checkNode(v: unknown, field: string) {
  if (!v || (v as { isNode?: boolean }).isNode !== true) throw new TypeError(field + ' expects a TSL node')
  if (
    field === 'thinTransmission' ||
    field === 'thinMask' ||
    field === 'thinThickness' ||
    field === 'thinColor'
  ) {
    const kind = declaredType(v as Node)
    const tint = field === 'thinColor'
    if (kind && (tint ? kind !== 'vec3' && kind !== 'color' : kind !== 'float')) {
      throw new TypeError(field + ' expects ' + (tint ? 'a linear RGB' : 'a float') + ' node')
    }
    if (v instanceof ConstNode) {
      const components = tint ? (v.value as Vector3 | Color).toArray() : [v.value as number]
      const limit = physicalControl(field)!.max!
      if (components.some(c => !Number.isFinite(Math.fround(c)) || c < 0 || c > limit)) {
        throw new RangeError(field + ' must be finite and between 0 and ' + limit)
      }
    }
  }
}
function scalar(n: Mask, field: string) {
  const { min, max } =
    physicalControl(field) ??
    (field === 'iridescenceThickness' ? iridescenceThicknessBounds : { min: 0, max: 1 })
  if (min === 0 && (n === 0 || (n instanceof ConstNode && n.value === 0))) return disabled
  if (typeof n === 'number') {
    if (!Number.isFinite(Math.fround(n))) throw new RangeError(field + ' must be a finite float32')
    if (min !== undefined && max !== undefined && (n < min || n > max)) {
      throw new RangeError(field + ' must be between ' + min + ' and ' + max)
    }
    return float(n)
  }
  checkNode(n, field)
  if (min === undefined || max === undefined) return n
  return min === 0 && max === 1 ? n.saturate() : n.clamp(min, max)
}
function colorValue(c: Color) {
  return vec3(c.r, c.g, c.b)
}
function rgb(v: Tint, field = 'color') {
  if (typeof v === 'string') {
    if (!/^#[a-fA-F0-9]{6}$/.test(v)) throw new TypeError('Expected an sRGB #RRGGBB color')
    return colorValue(new Color(v))
  }
  checkNode(v, field)
  return v.rgb
}
function sheen(v: Tint) {
  if (v === '#000000') return noSheen
  if (v instanceof ConstNode) {
    const c = v.value
    if (
      (c instanceof Vector3 && c.lengthSq() === 0) ||
      (c instanceof Color && c.r === 0 && c.g === 0 && c.b === 0)
    )
      return noSheen
  }
  return rgb(v).saturate()
}

/** Linear mask sampling. Passing custom UVs bypasses the texture transform. */
export function maskTexture(
  map: Texture,
  channel: 'r' | 'g' | 'b' | 'a' = 'r',
  coordinates?: Node<'vec2'>,
): Scalar {
  if (!map?.isTexture || map.colorSpace !== NoColorSpace)
    throw new TypeError('Mask requires a NoColorSpace texture')
  if (!['r', 'g', 'b', 'a'].includes(channel)) throw new TypeError('Invalid mask channel')
  if (coordinates !== undefined) checkNode(coordinates, 'mask UV')
  const texel = coordinates ? texture(map, coordinates) : texture(map)
  return texel[channel]
}

// Both inputs are evaluated first so sampling and derivatives never sit in a
// mask-dependent branch. At the two endpoints leave the source normals exact.
const lerpNormal = wgslFn<Node[]>(`
fn trrt_layer_normal(a: vec3f, b: vec3f, weight: f32) -> vec3f {
  if (weight <= 0.) { return a; }
  if (weight >= 1.) { return b; }
  let n = mix(a, b, weight);
  let l2 = dot(n, n);
  if (l2 < 1e-12) { return a; }
  return n * inverseSqrt(l2);
}
`)
const fields = [
  'color',
  'emissive',
  'roughness',
  'metalness',
  'normal',
  'clearcoat',
  'clearcoatNormal',
  'clearcoatRoughness',
  'iridescence',
  'iridescenceThickness',
  'sheenColor',
  'sheenRoughness',
  'dielectricF0',
  'transmission',
  'thickness',
  'attenuationColor',
  'attenuationDistance',
  'ior',
  'dispersion',
  'anisotropy',
  'anisotropyRotation',
  'thinTransmission',
  'thinMask',
  'thinColor',
  'thinThickness',
] as const

/** Ordered coverage blending before lighting. This operates on attributes, never final pixels. */
export function blend(base: Surface, layer: SurfaceLayer, mask: Mask = 1): Surface {
  if (
    !base?.color?.isNode ||
    !layer ||
    Array.isArray(layer) ||
    typeof layer !== 'object' ||
    (layer as { isMaterial?: boolean }).isMaterial
  ) {
    throw new TypeError('blend expects a surface and a partial set of PBR attributes')
  }
  if (mask instanceof ConstNode && mask.value === 0) mask = 0
  const w = scalar(mask, 'mask')
  const out = { ...base }
  for (const raw of Object.keys(layer)) {
    const key = raw as keyof SurfaceLayer
    const value = layer[key]
    if (!fields.includes(key)) throw new TypeError('Unknown PBR field ' + key)
    if (value === undefined || base[key] === value) continue
    checkNode(base[key], key)
    if (key === 'normal' || key === 'clearcoatNormal') {
      checkNode(value, key)
      if (mask !== 0)
        out[key] = mask === 1 ? (value as Vector) : (lerpNormal(base[key], value as Vector, w) as Vector)
    } else if (
      key === 'color' ||
      key === 'emissive' ||
      key === 'sheenColor' ||
      key === 'attenuationColor' ||
      key === 'thinColor'
    ) {
      const target =
        key === 'sheenColor'
          ? sheen(value as Tint)
          : key === 'attenuationColor' || key === 'thinColor'
            ? rgb(value as Tint, key).saturate()
            : rgb(value as Tint)
      if (mask !== 0 && target !== base[key]) out[key] = mask === 1 ? target : mix(base[key], target, w)
    } else {
      const target = scalar(value as Mask, key)
      if (mask !== 0 && target !== base[key])
        out[key] = mask === 1 ? target : mixScalar(key, base[key], target, w)
    }
  }
  return out
}

/**
 * Extract the metallic/roughness channels of an opaque standard material.
 * Texture references are borrowed. Scalars are snapshotted at composition time.
 * Alpha, AO, shading extensions and draw state belong to the host.
 */
export function standardLayer(source: MeshStandardMaterial): SurfaceLayer {
  if (!source?.isMeshStandardMaterial || (source as MeshPhysicalMaterial).isMeshPhysicalMaterial) {
    throw new TypeError('standardLayer requires a standard metallic/roughness material')
  }
  if (
    source.transparent ||
    source.alphaTest > 0 ||
    source.alphaHash ||
    source.alphaMap ||
    source.opacity !== 1 ||
    source.vertexColors
  ) {
    throw new TypeError(
      'standardLayer requires an opaque donor without vertex colors. Provide coverage and vertex attributes explicitly.',
    )
  }
  if (source.bumpMap || source.normalMapType !== TangentSpaceNormalMap || source.displacementMap) {
    throw new TypeError('Use a tangent-space normal map or supply the attributes explicitly')
  }
  const color = colorValue(source.color)
  const emission = colorValue(source.emissive.clone().multiplyScalar(source.emissiveIntensity))
  return {
    color: source.map ? color.mul(texture(source.map).rgb) : color,
    normal: source.normalMap
      ? normalMap(texture(source.normalMap), uniform(source.normalScale.clone()))
      : normalView,
    metalness: source.metalnessMap ? texture(source.metalnessMap).b.mul(source.metalness) : source.metalness,
    roughness: source.roughnessMap ? texture(source.roughnessMap).g.mul(source.roughness) : source.roughness,
    emissive: source.emissiveMap ? emission.mul(texture(source.emissiveMap).rgb) : emission,
  }
}
/**
 * Compose unlit attributes on a glTF host, in its original draw call.
 * All texture and uniform inputs remain caller-owned. Reuse a program to share
 * its external controls, or construct a fresh closure for independent instances.
 */
export class LayeredMaterial extends PhysicalSurfaceMaterial {
  #program: SurfaceProgram
  #physical: boolean
  #f0?: Scalar
  constructor(source: MeshStandardMaterial | LayeredMaterial, program: SurfaceProgram) {
    super()
    const copied = source instanceof LayeredMaterial
    if (!copied && !source?.isMeshStandardMaterial)
      throw new TypeError('Expected a MeshStandardMaterial or MeshPhysicalMaterial')
    if (typeof program !== 'function') throw new TypeError('Expected a surface program')
    this.#physical = copied
      ? source.#physical
      : Boolean((source as MeshPhysicalMaterial).isMeshPhysicalMaterial)
    if (this.#physical) MeshPhysicalMaterial.prototype.copy.call(this, source)
    else MeshStandardMaterial.prototype.copy.call(this, source)
    const parent = copied ? source.#program : undefined
    this.#program = parent ? base => program(parent(base)) : program
    this.#install()
  }

  #install() {
    // r187 carries base-map alpha in materialColor when a map is present.
    const rgba = this.map ? (materialColor as unknown as Node<'vec4'>) : vec4(materialColor, 1)
    const original: Surface = {
      color: rgba.rgb,
      normal: materialNormal,
      roughness: materialRoughness,
      metalness: materialMetalness,
      emissive: materialEmissive.rgb,
      clearcoat: materialClearcoat,
      clearcoatNormal: materialClearcoatNormal,
      clearcoatRoughness: materialClearcoatRoughness,
      dielectricF0: float(0.04),
      ...surfaceOptics(this),
    }
    const out = this.#program(Object.freeze(original))
    if (!out || typeof out !== 'object') throw new TypeError('Surface program must return a surface')
    for (const field of fields) checkNode(out[field], field)
    this.#f0 = out.dielectricF0 === original.dielectricF0 ? undefined : out.dielectricF0
    if (this.#physical && this.#f0)
      throw new TypeError('A physical host controls specular reflectance through its own IOR')
    this.colorNode = out.color === original.color ? null : vec4(out.color, rgba.a)
    this.normalNode = out.normal === original.normal ? null : out.normal
    this.roughnessNode = out.roughness === original.roughness ? null : out.roughness
    this.metalnessNode = out.metalness === original.metalness ? null : out.metalness
    this.emissiveNode = out.emissive === original.emissive ? null : out.emissive
    this.clearcoatNode = out.clearcoat === original.clearcoat ? null : out.clearcoat
    this.clearcoatNormalNode = out.clearcoatNormal === original.clearcoatNormal ? null : out.clearcoatNormal
    this.clearcoatRoughnessNode =
      out.clearcoatRoughness === original.clearcoatRoughness ? null : out.clearcoatRoughness
    installOptics(this, original, out)
    if (this.#f0 && (this.iorNode || this.useTransmission)) {
      throw new TypeError('Use ior instead of dielectricF0 for refracting layers')
    }
  }

  override setupSpecular() {
    if (this.#physical || this.iorNode || this.useTransmission) return super.setupSpecular()
    if (!this.#f0) return MeshStandardNodeMaterial.prototype.setupSpecular.call(this)
    const f0 = vec3(this.#f0)
    specularColor.assign(f0)
    specularColorBlended.assign(mix(f0, diffuseColor.rgb, metalness))
    specularF90.assign(1)
  }

  override clone(): this {
    return new LayeredMaterial(this, base => base) as this
  }
  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof LayeredMaterial))
      throw new TypeError('LayeredMaterial.copy expects a LayeredMaterial')
    MeshPhysicalMaterial.prototype.copy.call(this, source)
    this.#program = source.#program
    this.#physical = source.#physical
    this.#install()
    this.needsUpdate = true
    return this
  }
}
