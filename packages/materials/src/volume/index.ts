import {
  AddEquation,
  BufferGeometry,
  CustomBlending,
  Float32BufferAttribute,
  Mesh,
  NodeMaterial,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RedFormat,
  RGBAFormat,
  Scene,
  type Node,
  type Texture,
} from 'three/webgpu'
import { float, positionGeometry, texture3D, vec4 } from 'three/tsl'
import type { SceneInputs } from '../scene/inputs.ts'
import {
  resolveVolume,
  volumeBounds,
  type VolumeBounds,
  type VolumeProfile,
  type VolumeSettings,
} from './profile.ts'
import { createVolumeUniforms, volumeFragment, type VolumeField } from './march.ts'

export * from './profile.ts'
export * from './reference.ts'
export type { VolumeField } from './march.ts'

/** Borrow a normalized, half or floating-point grid. Hardware filtering follows
 * the texture's sampler. A scalar texture's implicit alpha of 1 is not a solid. */
export function createVolumeField3D(
  texture: Texture,
  bounds: VolumeBounds,
  channels: 'density' | 'fluid' = 'density',
): VolumeField {
  if (
    !texture?.isTexture ||
    !(
      ('is3DTexture' in texture && texture.is3DTexture) ||
      ('isData3DTexture' in texture && texture.isData3DTexture)
    ) ||
    texture.colorSpace !== NoColorSpace ||
    (texture.format !== RGBAFormat && texture.format !== RedFormat) ||
    (channels === 'fluid' && texture.format !== RGBAFormat)
  ) {
    throw new TypeError('Expected a non-color R or RGBA 3D texture (fluid requires RGBA)')
  }
  if (channels !== 'density' && channels !== 'fluid')
    throw new TypeError('Expected density or fluid channels')
  return {
    ...volumeBounds(bounds),
    sample(uvw: Node<'vec3'>) {
      const rgba = texture3D(texture, uvw).level(float(0))
      return channels === 'fluid' ? rgba : vec4(rgba.r, 0, 0, 0)
    },
  }
}

export interface VolumeOptions {
  /** Frozen opaque capture for this view. If absent, integrate as far as the camera's far plane. */
  readonly scene?: SceneInputs
  readonly definition?: VolumeSettings
  readonly renderOrder?: number
}
export interface VolumeLayer {
  readonly scene: Scene
  readonly mesh: Mesh<BufferGeometry, NodeMaterial>
  readonly material: NodeMaterial
  readonly definition: VolumeProfile
  readonly bounds: VolumeBounds
  readonly disposed: boolean
  set(patch: VolumeSettings): void
  setBounds(bounds: VolumeBounds): void
  dispose(): void
}

/** A full-screen triangle with one premultiplied linear HDR output. The caller
 * owns field storage and opaque inputs. The layer owns its geometry and material. */
export function createVolumeLayer(field: VolumeField, options: VolumeOptions = {}): VolumeLayer {
  if (typeof field?.sample !== 'function') throw new TypeError('VolumeField.sample must be a function')
  let bounds = volumeBounds(field),
    definition = resolveVolume(options.definition)
  const order = options.renderOrder ?? 0
  if (!Number.isFinite(order)) throw new RangeError('Expected a finite renderOrder')
  const bindings = createVolumeUniforms()
  bindings.set(definition)
  bindings.bounds(bounds)
  const fragment = volumeFragment(field, options.scene ?? {}, bindings.u)
  const material = new NodeMaterial(),
    geometry = new BufferGeometry(),
    scene = new Scene()
  const mesh = new Mesh(geometry, material)
  let disposed = false
  function release() {
    disposed = true
    material.removeEventListener('dispose', release)
    try {
      mesh.removeFromParent()
    } finally {
      geometry.dispose()
    }
  }
  function dispose() {
    if (disposed) return
    try {
      release()
    } finally {
      material.dispose()
    }
  }
  function active() {
    if (disposed) throw new Error('Volume layer disposed')
  }
  try {
    material.name = 'Volume integration'
    material.vertexNode = vec4(positionGeometry.xy, 0, 1)
    material.fragmentNode = fragment
    material.depthTest = material.depthWrite = material.fog = material.lights = material.toneMapped = false
    material.transparent = true
    material.blending = CustomBlending
    material.blendEquation = material.blendEquationAlpha = AddEquation
    material.blendSrc = material.blendSrcAlpha = OneFactor
    material.blendDst = material.blendDstAlpha = OneMinusSrcAlphaFactor
    material.addEventListener('dispose', release)
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    mesh.frustumCulled = false
    mesh.renderOrder = order
    scene.add(mesh)
    return {
      scene,
      mesh,
      material,
      get definition() {
        return definition
      },
      get bounds() {
        return bounds
      },
      get disposed() {
        return disposed
      },
      set(patch) {
        active()
        definition = resolveVolume(patch, definition)
        bindings.set(definition)
      },
      setBounds(box) {
        active()
        bounds = volumeBounds(box)
        bindings.bounds(bounds)
      },
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
