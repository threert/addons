import * as T from 'three/webgpu'
import {
  F_Schlick,
  Fn,
  clearcoat,
  clearcoatNormalView,
  float,
  lights,
  mrt,
  normalViewGeometry,
  positionView,
  positionViewDirection,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { invalid, numeric, properties } from './profile.ts'

export interface DiffusionSurface {
  /** Red channel in UV0. Null restores full coverage. The texture is borrowed. */
  readonly mask?: T.Texture | null
  readonly strength?: number
  readonly radiusScale?: number
}
export type Surface = Required<DiffusionSurface>
export function surface(options: DiffusionSurface, previous?: Surface): Surface {
  properties(options, ['mask', 'strength', 'radiusScale'])
  const { mask, strength, radiusScale } = { mask: null, strength: 1, radiusScale: 1, ...previous, ...options }
  if (
    mask !== null &&
    (!(mask instanceof T.Texture) ||
      mask.colorSpace !== T.NoColorSpace ||
      mask.isArrayTexture ||
      'isCubeTexture' in mask ||
      'isData3DTexture' in mask ||
      'is3DTexture' in mask ||
      'isDepthTexture' in mask ||
      'isDataArrayTexture' in mask ||
      mask.isRenderTargetTexture ||
      mask.format === T.RedIntegerFormat ||
      mask.format === T.RGIntegerFormat ||
      mask.format === T.RGBAIntegerFormat)
  ) {
    invalid('/mask', mask?.name, 'non-color 2D texture or null')
  }
  return Object.freeze({
    mask,
    strength: numeric(strength, '/strength', 0, 1),
    radiusScale: numeric(radiusScale, '/radiusScale', 0.01, 64),
  })
}
export function supported(material: T.Material) {
  const m = material as T.MeshPhysicalNodeMaterial
  if (
    !m ||
    typeof m !== 'object' ||
    !('isMeshStandardMaterial' in m && m.isMeshStandardMaterial) ||
    m.transparent ||
    !m.depthWrite ||
    !m.depthTest ||
    !m.colorWrite ||
    m.transmission > 0 ||
    m.transmissionNode ||
    m.backdropNode ||
    m.mrtNode ||
    m.fragmentNode ||
    m.outputNode ||
    m.depthNode ||
    m.alphaHash ||
    m.stencilWrite ||
    (m.blending !== T.NormalBlending && m.blending !== T.NoBlending)
  ) {
    invalid(
      '/material',
      m?.name,
      'depth-writing opaque Three standard/physical material with built-in output',
    )
  }
}

export function captureSurface() {
  const fallback = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  fallback.needsUpdate = true
  const target = new T.RenderTarget(1, 1, {
    count: 2,
    type: T.HalfFloatType,
    generateMipmaps: false,
    samples: 0,
    depthTexture: new T.DepthTexture(1, 1, T.FloatType),
  })
  target.textures[0].name = 'diffusionLight'
  target.textures[1].name = 'diffusionGuide'
  const controls = uniform(new T.Vector3())
  const coord = Fn(builder => (builder.geometry.hasAttribute('uv') ? uv() : vec2(0.5)))()
  const coverage = texture(fallback, coord)

  // All LightsNode instances publish the same aggregate diffuse property.
  // Use its post-lighting value, before specular or emissive is added.
  // PhysicalLightingModel.finish attenuates the substrate by the clearcoat.
  const diffuse = lights([]).totalDiffuseNode
  const attenuated = Fn(builder => {
    const m = builder.material as T.MeshPhysicalNodeMaterial
    if (!m.useClearcoat && !(m.clearcoat > 0)) return diffuse
    const fresnel = F_Schlick({
      dotVH: clearcoatNormalView.dot(positionViewDirection).saturate(),
      f0: vec3(0.04),
      f90: float(1),
    }) as unknown as T.Node<'vec3'>
    return diffuse.mul(fresnel.mul(clearcoat).oneMinus())
  })()
  const fog = uniform(new T.Vector4(0, 1, 0, 0))
  const z = positionView.z.negate()
  const t = z.sub(fog.x).div(fog.y.sub(fog.x).max(1e-6)).saturate()
  const range = t.mul(t).mul(t.mul(-2).add(3)).oneMinus()
  const optical = z.mul(fog.z)
  const visibility = fog.w.greaterThan(0).select(range, optical.mul(optical).negate().exp())
  const attachments = mrt({
    diffusionLight: vec4(attenuated.mul(visibility), coverage.r.saturate().mul(controls.y)),
    // Store radius scale in normal length. Binary16 exactly represents integer tags up to 2048.
    diffusionGuide: vec4(normalViewGeometry.normalize().mul(controls.z), controls.x),
  })
  attachments.setClearColor('diffusionLight', 0, 0)
  attachments.setClearColor('diffusionGuide', 0, 0)
  return {
    target,
    attachments,
    select(tag: number, values: Surface, mist: T.Fog | T.FogExp2 | null) {
      if (mist instanceof T.Fog) fog.value.set(mist.near, mist.far, 0, 1)
      else fog.value.set(0, 1, mist?.density ?? 0, 0)
      controls.value.set(tag, values.strength, values.radiusScale)
      coverage.value = values.mask ?? fallback
    },
    reset() {
      coverage.value = fallback
    },
    dispose() {
      try {
        target.dispose()
      } finally {
        fallback.dispose()
      }
    },
  }
}
