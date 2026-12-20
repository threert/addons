import * as T from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  float,
  ivec2,
  positionGeometry,
  screenUV,
  texture,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { diffusionKernel, type DiffusionProfile } from './profile.ts'

type Pixel = T.Node<'ivec2'>
type Scalar = T.Node<'float'>

/** The material reads only frozen attachments. Explicit texel loads avoid
 * filtered material IDs and mixing a foreground sample into the background. */
export function makeGather(source: T.RenderTarget, capture: T.RenderTarget) {
  const beauty = texture(source.texture)
  const zOpaque = texture<'float'>(source.depthTexture!)
  const zSelected = texture<'float'>(capture.depthTexture!)
  const diffuse = texture(capture.textures[0]),
    guide = texture(capture.textures[1])
  const taps = uniform(0, 'int'),
    strength = uniform(0),
    mm = uniform(0),
    depthGate = uniform(0),
    normalCut = uniform(0)
  const size = uniform(new T.Vector2()),
    tolerance = uniform(0)
  const offsets = Array.from({ length: 129 }, () => new T.Vector4())
  const mass = Array.from({ length: 129 }, () => new T.Vector4())
  const offsetTable = uniformArray<'vec4'>(offsets, 'vec4'),
    weightTable = uniformArray<'vec4'>(mass, 'vec4')
  let last: DiffusionProfile | undefined
  function configure(input: T.RenderTarget, profile: DiffusionProfile) {
    beauty.value = input.texture
    zOpaque.value = input.depthTexture!
    size.value.set(input.width, input.height)
    // Identical Depth32Float draws can be compared exactly. A normalized
    // 24-bit source needs one quantization step of slack.
    tolerance.value = input.depthTexture!.type === T.FloatType ? 0 : 1.2e-7
    if (last === profile) return
    if (
      !last ||
      last.samples !== profile.samples ||
      last.distanceMm.some((v, i) => v !== profile.distanceMm[i])
    ) {
      const kernel = diffusionKernel(profile)
      kernel.forEach(([x, y, r, g, b], index) => {
        offsets[index].set(x, y, 0, 0)
        mass[index].set(r, g, b, 0)
      })
      taps.value = kernel.length
    }
    strength.value = profile.strength
    mm.value = profile.millimetersPerUnit
    depthGate.value = profile.depthFalloffMm
    normalCut.value = profile.normalThreshold
    last = profile
  }

  function view(pixel: Pixel, depth: Scalar) {
    const ndc = vec2(pixel).add(0.5).div(size).mul(2).sub(1)
    const h = cameraProjectionMatrixInverse.mul(vec4(ndc.x, ndc.y.negate(), depth, 1))
    return h.xyz.div(h.w)
  }
  function visible(pixel: Pixel, depth: Scalar) {
    return zOpaque.load(pixel).sub(depth).abs().lessThanEqual(tolerance)
  }

  const fragment = Fn(() => {
    const pixel = ivec2(screenUV.mul(size))
    const base = beauty.load(pixel).toVar()
    const center = diffuse.load(pixel).toVar()
    const here = guide.load(pixel).toVar()
    const depth = zSelected.load(pixel).toVar()
    const result = base.rgb.toVar()
    If(center.a.greaterThan(0).and(here.a.greaterThan(0)).and(visible(pixel, depth)), () => {
      const origin = view(pixel, depth).toVar()
      const n = here.z.lessThan(0).select(here.xyz.negate(), here.xyz).normalize().toVar()
      // Build an orthonormal tangent frame without an unstable pole at n.z = -1.
      const k = n.z.add(1).reciprocal()
      const xy = n.x.mul(n.y).mul(k).negate()
      const east = vec3(n.x.mul(n.x).mul(k).oneMinus(), xy, n.x.negate())
      const north = vec3(xy, n.y.mul(n.y).mul(k).oneMinus(), n.y.negate())
      const scale = here.xyz.length().div(mm)
      const delta = vec3(0).toVar()
      const weight = weightTable.element(0).xyz.mul(center.a).toVar()
      Loop({ start: 1, end: taps, type: 'int', condition: '<' }, ({ i }) => {
        const offset = offsetTable.element(i).xy.mul(scale)
        const point = origin.add(east.mul(offset.x)).add(north.mul(offset.y))
        const clip = cameraProjectionMatrix.mul(vec4(point, 1))
        const uv = clip.xy.mul(vec2(0.5, -0.5)).div(clip.w.max(1e-8)).add(0.5)
        const inside = uv.x
          .greaterThanEqual(0)
          .and(uv.y.greaterThanEqual(0))
          .and(uv.x.lessThan(1))
          .and(uv.y.lessThan(1))
          .and(clip.w.greaterThan(0))

        If(inside, () => {
          const q = ivec2(uv.mul(size)).toVar()
          const other = guide.load(q).toVar(),
            z = zSelected.load(q).toVar()
          If(other.a.equal(here.a).and(visible(q, z)), () => {
            const sample = diffuse.load(q).toVar()
            const mid = ivec2(vec2(pixel.add(q)).mul(0.5))
            const valid = guide
              .load(mid)
              .a.equal(here.a)
              .and(diffuse.load(mid).a.greaterThan(0))
              .and(visible(mid, zSelected.load(mid)))
            // Distance to the receiver's plane protects steps but permits smooth
            // oblique surfaces, where an axial |z1-z0| test would be too strict.
            const separation = view(q, z).sub(origin).dot(n).mul(mm).div(depthGate)
            const depthWeight = separation.mul(separation).oneMinus().saturate()
            const cosine = here.xyz.normalize().dot(other.xyz.normalize())
            const angle = cosine.sub(normalCut).div(normalCut.oneMinus()).saturate()
            const gate = depthWeight.mul(depthWeight).mul(angle).mul(sample.a)
            const w = weightTable.element(i).xyz.mul(valid.select(gate, float(0)))
            delta.addAssign(sample.rgb.sub(center.rgb).mul(w))
            weight.addAssign(w)
          })
        })
      })
      // Filtering the diffuse difference leaves the original specular and
      // emissive contributions and alpha untouched. Normalize RGB separately.
      result.addAssign(delta.div(weight.max(1e-8)).mul(strength).mul(center.a))
    })
    return vec4(result, base.a)
  })()

  const material = new T.NodeMaterial()
  material.name = 'Subsurface diffuse transport'
  material.blending = T.NoBlending
  material.depthTest = material.depthWrite = material.toneMapped = material.fog = material.lights = false
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = fragment
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const mesh = new T.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new T.Scene()
  scene.add(mesh)
  return {
    scene,
    configure,
    dispose() {
      mesh.removeFromParent()
      try {
        geometry.dispose()
      } finally {
        material.dispose()
      }
    },
  }
}
