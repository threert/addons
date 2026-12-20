import {
  PhysicalLightingModel,
  type DataTexture,
  type MeshPhysicalNodeMaterial,
  type Node,
} from 'three/webgpu'
import {
  F_Schlick,
  diffuseContribution,
  float,
  materialColor,
  materialRoughness,
  mx_noise_float,
  normalLocal,
  normalView,
  normalViewGeometry,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  specularColor,
  specularF90,
  texture,
  transformNormalToView,
  vec2,
  vec3,
  wgslFn,
} from 'three/tsl'
import { diffusionHeight, diffusionWidth } from './skin-diffusion.ts'

type Scalar = Node<'float'>

// Eight jittered lattice points bound the nearest pore in the useful support of
// the bell-shaped depression. Return its analytic slope in xyz and coverage in w.
const poreField = wgslFn<Node[]>(`
fn trrt_skin_pores(p: vec3f) -> vec4f {
  let base = vec3i(floor(p));
  let f = fract(p);
  var nearest = vec3f(2.0);
  var distance2 = 12.0;
  for (var i = 0u; i < 8u; i++) {
    let corner = vec3u(i & 1u, (i >> 1u) & 1u, i >> 2u);
    var h = (bitcast<vec3u>(base) + corner) * 1664525u + vec3u(1013904223u);
    h = h ^ (h.yzx * 2246822519u) ^ (h.zxy * 3266489917u);
    h = (h ^ (h >> vec3u(16u))) * 2246822519u;
    let random = vec3f(h >> vec3u(8u)) / 16777216.0;
    let delta = f - vec3f(corner) - (random - 0.5) * 0.68;
    let d2 = dot(delta, delta);
    nearest = select(nearest, delta, d2 < distance2);
    distance2 = min(distance2, d2);
  }
  let dx = dpdx(p);
  let dy = dpdy(p);
  let footprint2 = max(dot(dx, dx), dot(dy, dy));
  let width2 = 0.032 + 0.14 * min(footprint2, 2.0);
  let visibility = 1.0 - smoothstep(0.12, 1.96, footprint2);
  let depth = 0.032 / width2 * visibility * exp(-distance2 / width2);
  return vec4f(nearest * (0.20 / width2 * depth), depth);
}
`)

/** Analytic local-space pore gradient (xyz) and occlusion profile (w). */
export function skinPores(positionInCells: Node<'vec3'>) {
  return (poreField(positionInCells) as Node<'vec4'>).toVar()
}

/** Local millimetre coordinates keep pores and pigment attached to the original surface. */
export function skinSurface(
  mm: Scalar,
  size: Scalar,
  pores: Scalar,
  oil: Scalar,
  variation: Scalar,
  roughness: Scalar = materialRoughness,
  tint: Node<'vec3'> = materialColor.rgb,
) {
  const point = positionGeometry.mul(mm)
  const field = skinPores(point.div(size))
  const depth = field.w.mul(pores)
  const n = normalLocal.normalize()
  const slope = field.xyz.sub(n.mul(field.xyz.dot(n))).mul(pores)
  const pigment = mx_noise_float(point.mul(0.041)).mul(0.45)
  const flush = mx_noise_float(point.mul(0.12)).add(mx_noise_float(point.mul(0.4)).mul(0.32))
  const modulation = vec3(0.08, -0.45, -0.58).mul(flush).add(pigment).mul(variation).add(1)
  return {
    colorNode: tint.mul(modulation).mul(depth.mul(0.17).oneMinus()).clamp(),
    normalNode: transformNormalToView(n.sub(slope).normalize()),
    roughnessNode: roughness.add(depth.mul(0.12)).min(1),
    // The thin oil film follows part of the relief and has its own GGX roughness.
    clearcoatNormalNode: transformNormalToView(n.sub(slope.mul(0.55)).normalize()),
    clearcoatNode: oil.mul(depth.mul(0.35).oneMinus()),
  }
}

/** Absolute mean curvature in inverse local units, before pore perturbation. */
function meanCurvature() {
  const x = positionLocal.dFdx()
  const y = positionLocal.dFdy()
  const area = x.cross(y)
  const n = normalLocal.normalize()
  // Reciprocal tangent basis removes the camera's foreshortening from dN/dP.
  const trace = n
    .dFdx()
    .dot(y.cross(area))
    .add(n.dFdy().dot(area.cross(x)))
  return trace.abs().mul(0.5).div(area.dot(area).max(1e-24))
}

export class SkinLightingModel extends PhysicalLightingModel {
  readonly #lut: DataTexture
  readonly #row: Scalar
  readonly #strength: Scalar
  readonly #geometryNormal: Node<'vec3'>

  constructor(
    lut: DataTexture,
    radiusInLocalUnits: Scalar,
    strength: Scalar,
    material?: MeshPhysicalNodeMaterial,
    spreadLimit?: number,
    geometryNormal: Node<'vec3'> = normalViewGeometry,
  ) {
    // The portrait adapter can also retain features of a physical glTF source.
    super(
      true,
      material?.useSheen,
      material?.useIridescence,
      material?.useAnisotropy,
      material?.useTransmission,
      material?.useDispersion,
      material?.useRetroreflection,
      material?.useDiffuseRoughness,
    )
    this.#lut = lut
    this.#strength = strength
    this.#geometryNormal = geometryNormal
    const angle = meanCurvature().mul(radiusInLocalUnits)
    const spread = spreadLimit === undefined ? angle.clamp() : angle.div(angle.div(spreadLimit).add(1))
    this.#row = spread
      .sqrt()
      .mul(diffusionHeight - 1)
      .add(0.5)
      .div(diffusionHeight)
  }

  override direct(...args: Parameters<PhysicalLightingModel['direct']>) {
    super.direct(...args)
    const { lightDirection, lightColor, reflectedLight } = args[0]
    const light = lightDirection as Node<'vec3'>
    const mu = this.#geometryNormal.dot(light).clamp(-1, 1)
    const column = mu
      .add(1)
      .mul(0.5 * (diffusionWidth - 1))
      .add(0.5)
      .div(diffusionWidth)
    const correction = texture(this.#lut, vec2(column, this.#row), float(0)).rgb
    // Leave both specular lobes intact. The incoming colour already includes
    // shadow visibility and distance/cone attenuation for this particular light.
    const delta = correction.mul(this.#strength).max(normalView.dot(light).clamp().negate())
    const dotVH = positionViewDirection.dot(light).mul(0.5).add(0.5).clamp().sqrt()
    // The r187 declaration drops the vector type of this Schlick result.
    const fresnel = F_Schlick({ f0: specularColor, f90: specularF90, dotVH }) as unknown as Node<'vec3'>
    const lambert = diffuseContribution.mul(1 / Math.PI).mul(fresnel.oneMinus())
    const diffuse = reflectedLight.directDiffuse as Node<'vec3'>
    diffuse.addAssign(lambert.mul(delta).mul(lightColor as Node<'vec3'>))
  }
}
