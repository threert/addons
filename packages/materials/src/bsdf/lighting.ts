import {
  EnvironmentNode,
  LightingModel,
  MeshStandardNodeMaterial,
  PhysicalLightingModel,
  type LightingModelDirectInput,
  type LightingModelDirectRectAreaInput,
  type LightingModelReflectedLight,
  type Node,
  type NodeBuilder,
  type Texture,
} from 'three/webgpu'
import {
  cameraWorldMatrix,
  DFGLUT,
  float,
  isolate,
  materialEnvIntensity,
  mix,
  normalView,
  normalWorld,
  pmremTexture,
  positionView,
  positionViewDirection,
  vec3,
} from 'three/tsl'
import type { MaterialTextureLease } from '../material-textures.ts'
import type { BsdfLocalFrame } from './plan.ts'
import { fresnel, refracted, outgoingPaths, type BsdfTransmissionNodes } from './transmission-tsl.ts'

type F = Node<'float'>
type V = Node<'vec3'>
type LightPair = { diffuse: V; specular: V }
type Boundary = { roughness: F; eta: F; frame?: BsdfLocalFrame<V, F>; emissive?: V }
export type Reflector = Boundary & { color: V; metalColor?: V; metalness: F }
type Film = Boundary & { absorption: V; thickness: F }
/** Resolved lighting inputs. Frame vectors passed to LayeredBsdfMaterial are in view space. */
export interface ScatteringStack {
  base: Reflector
  transmission?: BsdfTransmissionNodes
  /** Original inner emitters and masks if the reflective prefix was merged. */
  emission?: { base?: V; merged: ScatteringStack['layers'] }
  layers: ({ kind: 'coat'; coverage: F; optical: Film } | { kind: 'mix'; coverage: F; optical: Reflector })[]
}

const sq = (x: F) => x.mul(x)
function attenuation(coat: Film, ni: F, no: F) {
  const inside = (cosine: F) => refracted(cosine, coat.eta).max(1e-6).reciprocal()
  const path = inside(ni).add(inside(no)).mul(coat.thickness)
  return coat.absorption.mul(path.negate()).exp()
}
function mixLight(a: LightPair, b: LightPair, w: F): LightPair {
  return { diffuse: mix(a.diffuse, b.diffuse, w), specular: mix(a.specular, b.specular, w) }
}
function coatLight(below: LightPair, reflection: V, transmission: V, coverage: F): LightPair {
  const carried = mix(vec3(1), transmission, coverage)
  return {
    diffuse: below.diffuse.mul(carried),
    specular: below.specular.mul(carried).add(reflection.mul(coverage)),
  }
}

// GGX with height-correlated Smith masking. Keep the small alpha term
// separate at normal incidence so polished lobes are stable in float32.
function ggx(roughness: F, ni: F, no: F, nh: F) {
  const a2 = sq(sq(roughness.max(0.045)))
  const cos2 = sq(nh)
  const denominator = cos2.oneMinus().add(a2.mul(cos2))
  const D = a2.div(sq(denominator).mul(Math.PI))
  const root = (x: F) => a2.add(a2.oneMinus().mul(sq(x))).sqrt()
  const visibility = ni
    .mul(root(no))
    .add(no.mul(root(ni)))
    .max(1e-7)
    .reciprocal()
    .mul(0.5)
  return D.mul(visibility)
}

/** GGX with anisotropic NDF and height-correlated Smith visibility.
 * Use the glTF width convention, with the brush axis as the broad axis. */
function brushed(roughness: F, frame: BsdfLocalFrame<V, F>, ni: F, no: F, wi: V, wo: V, h: V) {
  const n = frame.normal,
    t = frame.tangent,
    b = n.cross(t)
  const ay = sq(roughness.max(0.045)),
    ax = mix(ay, float(1), sq(frame.anisotropy))
  const v = vec3(t.dot(h).div(ax), b.dot(h).div(ay), n.dot(h))
  // |v|² >= 1 for a valid unit half vector. Guard the antipodal case,
  // which contributes zero and otherwise divides by zero.
  const d = ax
    .mul(ay)
    .mul(Math.PI)
    .mul(sq(v.dot(v).max(0.5)))
    .reciprocal()
  const root = (v: V, cosine: F) => vec3(ax.mul(t.dot(v)), ay.mul(b.dot(v)), cosine).length()
  return d.mul(0.5).div(
    ni
      .mul(root(wo, no))
      .add(no.mul(root(wi, ni)))
      .max(1e-7),
  )
}

/** One evaluation per actual light. All terms are linear and unexposed. */
function directional(stack: ScatteringStack, wi: V): LightPair {
  const wo = positionViewDirection,
    n = normalView
  const half = wi.add(wo)
  const h = half.div(half.length().max(1e-20))
  const ni = n.dot(wi).saturate(),
    no = n.dot(wo).saturate()
  const nh = n.dot(h).saturate(),
    oh = wo.dot(h).saturate()
  const cosine = no.greaterThan(0).select(ni, float(0))
  const schlick = sq(sq(oh.oneMinus())).mul(oh.oneMinus())

  function boundary({ eta, roughness, frame }: Boundary) {
    const li = frame ? frame.normal.dot(wi).saturate() : ni
    const lo = frame ? frame.normal.dot(wo).saturate() : no
    const fi = fresnel(li, eta),
      fo = fresnel(lo, eta)
    const projection = frame
      ? li
          .div(ni.max(1e-20))
          .min(1)
          .mul(lo.div(no.max(1e-20)).min(1))
      : float(1)
    const dv = frame
      ? brushed(roughness, frame, li, lo, wi, wo, h).mul(projection)
      : ggx(roughness, ni, no, nh)
    const specular = fresnel(oh, eta).min(fi).min(fo).mul(dv)
    return { dv, specular, projection, li, lo, through: fi.oneMinus().mul(fo.oneMinus()) }
  }
  function surface(s: Reflector): LightPair {
    const { dv, specular, through, projection } = boundary(s)
    const metal = mix(s.metalColor ?? s.color, vec3(1), schlick).mul(dv)
    return {
      diffuse: s.color
        .mul(s.metalness.oneMinus())
        .mul(through)
        .mul(projection)
        .mul(1 / Math.PI),
      specular: mix(vec3(specular), metal, s.metalness),
    }
  }
  let result = surface(stack.base)
  for (const l of stack.layers) {
    if (l.kind === 'mix') result = mixLight(result, surface(l.optical), l.coverage)
    else {
      const { specular, through, li, lo } = boundary(l.optical)
      const transmission = attenuation(l.optical, li, lo).mul(through)
      result = coatLight(result, vec3(specular), transmission, l.coverage)
    }
  }
  return { diffuse: result.diffuse.mul(cosine), specular: result.specular.mul(cosine) }
}

interface LightingContext {
  reflectedLight: LightingModelReflectedLight
  lightingModel: StackLighting
  irradiance: V
  iblIrradiance: V
  radiance: V
  ambientOcclusion: F
}

// PMREM and DFG are isotropic tables. Approximate an elliptical footprint
// by equal-area roughness and bend the reflection axis like Three does.
function environmentWidth(s: Boundary) {
  if (!s.frame) return s.roughness
  const r = s.roughness.max(0.045),
    ay = sq(r)
  const ax = mix(ay, float(1), sq(s.frame.anisotropy))
  return ax.mul(ay).sqrt().sqrt()
}
function environmentNormal(s: Boundary) {
  if (!s.frame) return normalView
  const { normal, tangent, anisotropy } = s.frame
  const b = normal.cross(tangent)
  const v = b.cross(positionViewDirection).cross(b)
  const bent = v.dot(v).greaterThan(1e-10).select(v, normal).normalize()
  const amount = sq(sq(anisotropy.mul(s.roughness.oneMinus()).oneMinus()))
  const candidate = mix(bent, normal, amount)
  return candidate.dot(candidate).greaterThan(1e-10).select(candidate, normal).normalize()
}

class StackEnvironment extends EnvironmentNode {
  override setup(builder: NodeBuilder) {
    const ctx = builder.context as LightingContext
    const environment = this.envNode! as V
    // PMREM injects a direction and mip override through the TSL context.
    // Resolve the arguments in the caller's texture context. Otherwise a
    // brushed width read from a map asks that very map for its own mip.
    const { getUV, getTextureLevel } = builder.context as { getUV?: unknown; getTextureLevel?: unknown }
    const surface = { getUV, getTextureLevel }
    function sample(direction: V, level: F) {
      const axis = direction.context(surface),
        width = level.context(surface)
      return isolate(
        environment.context({ getUV: () => axis, getTextureLevel: () => width }).mul(materialEnvIntensity),
      ) as unknown as V
    }
    const model = ctx.lightingModel
    if (model.optics.some(s => 'color' in s && !s.frame)) {
      ctx.iblIrradiance.addAssign(sample(normalWorld, float(1)).mul(Math.PI))
    }
    for (const lobe of model.optics) {
      const r = environmentWidth(lobe),
        n = environmentNormal(lobe)
      const mirror = positionViewDirection.negate().reflect(n)
      const v = mix(mirror, n, sq(sq(r)))
      const direction = v.dot(v).greaterThan(1e-10).select(v, n).transformDirection(cameraWorldMatrix)
      model.radiances.set(lobe, sample(direction, r))
      if (lobe.frame && 'color' in lobe) {
        const axis = lobe.frame.normal.transformDirection(cameraWorldMatrix)
        model.irradiances.set(lobe, sample(axis, float(1)).mul(Math.PI))
      }
    }
    return null
  }
}

class StackLighting extends PhysicalLightingModel {
  readonly stack: ScatteringStack
  readonly optics: Boundary[]
  readonly radiances = new Map<Boundary, V>()
  readonly irradiances = new Map<Boundary, V>()
  constructor(stack: ScatteringStack) {
    super()
    this.stack = stack
    this.optics = [stack.base, ...stack.layers.map(l => l.optical)]
  }

  override start(builder: NodeBuilder) {
    // Skip PhysicalLightingModel's single-lobe DFG and compensation.
    LightingModel.prototype.start.call(this, builder)
  }

  override direct({ lightDirection, lightColor, reflectedLight }: LightingModelDirectInput) {
    const { diffuse, specular } = directional(this.stack, lightDirection as V)
    ;(reflectedLight.directDiffuse as V).addAssign(diffuse.mul(lightColor as V))
    ;(reflectedLight.directSpecular as V).addAssign(specular.mul(lightColor as V))
  }

  override directRectArea(data: LightingModelDirectRectAreaInput) {
    // Four-point quadrature, not a single LTC fitted to an averaged roughness.
    const halfWidth = data.halfWidth as V,
      halfHeight = data.halfHeight as V
    const cross = halfWidth.cross(halfHeight)
    const center = (data.lightPosition as V).sub(positionView)
    const k = Math.sqrt(1 / 3)
    for (const u of [-k, k])
      for (const v of [-k, k]) {
        const p = center.add(halfWidth.mul(u)).add(halfHeight.mul(v))
        const d2 = p.dot(p).max(1e-7)
        const lightDirection = p.div(d2.sqrt())
        const solidAngle = lightDirection.dot(cross).max(0).div(d2)
        const lightColor = (data.lightColor as V).mul(solidAngle)
        this.direct({ ...data, lightDirection, lightColor })
      }
  }

  override indirect(builder: NodeBuilder) {
    const ctx = builder.context as LightingContext
    const no = normalView.dot(positionViewDirection).saturate()
    // Mean cosine of a cosine-weighted hemisphere. Used for the incoming
    // path of diffuse illumination where the individual directions are lost.
    const incident = float(2 / 3)
    const diffuseLight = (s: Boundary) =>
      ctx.irradiance.add(this.irradiances.get(s) ?? ctx.iblIrradiance).mul(1 / Math.PI)
    const environment = (s: Boundary) => this.radiances.get(s) ?? ctx.radiance
    function boundary(s: Boundary) {
      const lo = s.frame ? s.frame.normal.dot(positionViewDirection).saturate() : no
      const projected = s.frame ? no.greaterThan(0).select(lo.div(no.max(1e-20)).min(1), float(0)) : float(1)
      const dfg = DFGLUT({ roughness: environmentWidth(s), dotNV: lo }) as unknown as Node<'vec2'>
      const f0 = sq(s.eta.sub(1).div(s.eta.add(1)))
      const f = fresnel(lo, s.eta)
      const reflection = dfg.x.mul(f0).add(dfg.y).saturate().min(f)
      return {
        dfg,
        reflection,
        lo,
        projected,
        through: f.oneMinus().mul(fresnel(incident, s.eta).oneMinus()),
      }
    }
    function surface(s: Reflector): LightPair {
      const { dfg, reflection, through, projected } = boundary(s)
      const metal = (s.metalColor ?? s.color).mul(dfg.x).add(dfg.y).saturate()
      return {
        diffuse: diffuseLight(s).mul(s.color).mul(s.metalness.oneMinus()).mul(through).mul(projected),
        specular: environment(s)
          .mul(mix(vec3(reflection), metal, s.metalness))
          .mul(projected),
      }
    }
    let result = surface(this.stack.base)
    for (const l of this.stack.layers) {
      if (l.kind === 'mix') result = mixLight(result, surface(l.optical), l.coverage)
      else {
        const { reflection, through, projected, lo } = boundary(l.optical)
        result = coatLight(
          result,
          environment(l.optical).mul(reflection).mul(projected),
          attenuation(l.optical, incident, lo).mul(through),
          l.coverage,
        )
      }
    }
    const ao = ctx.ambientOcclusion.saturate()
    ;(ctx.reflectedLight.indirectDiffuse as V).addAssign(result.diffuse.mul(ao))
    ;(ctx.reflectedLight.indirectSpecular as V).addAssign(result.specular.mul(ao))
  }
}

/** A clone shares the original graph and live bindings until the last copy
 * is disposed. program.create(context) gives an independent graph instead. */
export class LayeredBsdfMaterial extends MeshStandardNodeMaterial {
  #stack: ScatteringStack
  #transmitted: V | undefined
  #resources?: { lease: MaterialTextureLease; users: number }
  readonly #samplers = new Map<Texture, ReturnType<typeof pmremTexture>>()

  constructor(stack: ScatteringStack, lease?: MaterialTextureLease) {
    super()
    this.#stack = stack
    const { transmitted, emitted } = outgoingPaths(stack)
    this.#transmitted = transmitted
    if (emitted) this.emissiveNode = emitted
    if (lease) this.#resources = { lease, users: 1 }
    this.roughnessNode = stack.base.roughness
    this.metalnessNode = stack.base.metalness
  }

  override setupLightingModel() {
    return new StackLighting(this.#stack)
  }

  // Three classifies the draw before the shader runs. Dynamic zero coverage
  // must preserve the transmission queue and program across live edits.
  get transmission() {
    return this.#stack.transmission ? 1 : 0
  }
  get useTransmission() {
    return !!this.#stack.transmission
  }
  get useDispersion() {
    return !!this.#stack.transmission?.dispersion
  }
  get transmissionNode() {
    return this.#stack.transmission?.amount ?? null
  }
  get thicknessNode() {
    return this.#stack.transmission?.thickness ?? null
  }
  get attenuationColorNode() {
    return this.#stack.transmission?.attenuationColor ?? null
  }
  get attenuationDistanceNode() {
    return this.#stack.transmission?.attenuationDistance ?? null
  }
  get dispersionNode() {
    return this.#stack.transmission?.dispersion ?? null
  }
  get iorNode() {
    return this.#stack.transmission?.base.eta ?? this.#stack.base.eta
  }

  override setupLighting(builder: NodeBuilder) {
    // Add exactly once, even in a scene with no direct or environment lights.
    // Three's single-surface backdrop mix would dim unrelated upper pigments.
    const reflected = super.setupLighting(builder) as V
    return this.#transmitted ? reflected.add(this.#transmitted) : reflected
  }

  override setupEnvironment(builder: NodeBuilder) {
    const environment = super.setupEnvironment(builder)
    if (!environment?.envNode) return null
    const source = environment.envNode as Node & {
      isTextureNode?: boolean
      value?: Texture
      isMaterialReferenceNode?: boolean
    }
    const map = source.isTextureNode ? source.value : source.isMaterialReferenceNode ? this.envMap : null
    if (!map) return new StackEnvironment(source)
    let sampler = this.#samplers.get(map)
    if (!sampler) {
      sampler = pmremTexture(map)
      this.#samplers.set(map, sampler)
    }
    return new StackEnvironment(sampler)
  }

  override customProgramCacheKey() {
    // Additional lighting inputs are hidden behind the lighting-model factory.
    // Three must not borrow another draw's node bindings.
    return super.customProgramCacheKey() + ':bsdf:' + this.uuid
  }

  override clone(): this {
    // Reuse the completed scene graph. A host callback may allocate a
    // pass-specific binding and must not run again merely to clone a draw.
    return new LayeredBsdfMaterial({ base: this.#stack.base, layers: [] }).copy(this) as this
  }

  override copy(source: this) {
    if (this === source) return this
    if (!(source instanceof LayeredBsdfMaterial)) throw new TypeError('Expected LayeredBsdfMaterial')
    super.copy(source)
    this.#release()
    this.#stack = source.#stack
    this.#transmitted = source.#transmitted
    this.#resources = source.#resources
    if (this.#resources) this.#resources.users++
    this.needsUpdate = true
    return this
  }

  #release() {
    if (this.#resources && --this.#resources.users === 0) this.#resources.lease.release()
    this.#resources = undefined
    for (const sampler of this.#samplers.values()) sampler.dispose()
    this.#samplers.clear()
  }

  override dispose() {
    this.#release()
    super.dispose()
  }
}
