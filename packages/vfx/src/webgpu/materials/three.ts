import * as T from 'three/webgpu'
import { float, mix, smoothstep, texture, uniform, vec2, vec4, wgslFn } from 'three/tsl'
import { check, child } from '../../error.ts'
import { applyRenderState } from '../render-state.ts'
import { usesEdgeFade, usesNearFade, validateLook, type Look, type UVTransform } from './index.ts'
import { universalRenderState, type UniversalParameters } from './spec.ts'

type Scalar = T.Node<'float'>
type UV = T.Node<'vec2'>
export type UniversalInputs = {
  readonly [K in keyof UniversalParameters]?: T.Node<NonNullable<UniversalParameters[K]>['type']>
}

/** A packed control stream can supply the same inputs as named expressions. */
type CustomStream = Readonly<Record<Look['ports'][number], T.Node>>
type Common = Readonly<{
  uv: T.Node // vec2, bottom-left origin
  tint: T.Node // vec4, linear RGB + opacity
  time: T.Node // seconds
  normal: T.Node // vec3, world normal
  view: T.Node // vec3, world camera minus vertex
  depth: T.Node // positive eye depth
  sceneDepth?: T.Node // sampled opaque depth in the same units
}>
export type Surface = Common & (CustomStream | { readonly inputs: UniversalInputs })

function importedInputs(def: Look, ctx: CustomStream): UniversalInputs {
  if (!def.ports.length) return {}
  function component(name: Look['ports'][number]): Scalar {
    if (!def.ports.includes(name)) return float(0)
    const value = ctx[name]
    check(value?.isNode, child('/materials', def.id) + '/surface/' + name, 'expected a TSL node')
    return value as Scalar
  }
  // Packed gain is a delta from the neutral multiplier of one.
  return {
    gain: component('gain').add(1),
    dissolve: component('dissolve'),
    uvOffsetU: component('uvOffsetU'),
    uvOffsetV: component('uvOffsetV'),
  }
}

function textureOf(def: Look, textures: ReadonlyMap<string, T.Texture>, slot: string): T.Texture {
  const file = def.textures[slot]
  const map = textures.get(file)
  check(map?.isTexture, child('/materials', def.id) + '/textures/' + slot, 'missing texture ' + file)
  return map
}

function mappedUV(uv: UV, map: UVTransform, time: Scalar): UV {
  const st = uniform(new T.Vector4(...map.scale, ...map.offset))
  const scroll = uniform(new T.Vector2(...map.scroll))
  return uv.mul(st.xy).add(st.zw).add(scroll.mul(time))
}

/** Apply after particle scale and rotation, before computing vertex depth and view.
 *  Use the original UV and a unit world-space normal. Amount is in world units. */
export function displaceWorld(
  def: Look,
  textures: ReadonlyMap<string, T.Texture>,
  position: T.Node<'vec3'>,
  normal: T.Node,
  uv: T.Node,
  time: T.Node,
  amount?: Scalar,
): T.Node<'vec3'> {
  const v = def.vertex
  if (!v) return position
  const map = textureOf(def, textures, 'vertex')
  const coord = mappedUV(uv as UV, v, time as Scalar)
  // Displacement uses the red channel at LOD zero.
  const distance = texture(map, coord)
    .level(float(0))
    .r.sub(0.5)
    .mul(2)
    .mul(amount ?? uniform(v.amount))
  return position.add((normal as T.Node<'vec3'>).mul(distance))
}

const polarUV = wgslFn<T.Node[]>(`
fn universalPolar(uv:vec2f)->vec2f {
  let c = uv * 2. - 1.;
  if (all(c == vec2f(0.))) { return vec2f(0., .5); }
  return vec2f(length(c), atan2(c.y,c.x) / 6.28318530718 + .5);
}`)

const edgeFade = wgslFn<T.Node[]>(`
fn universalFade(uv:vec2f, widths:vec4f)->f32 {
  let d = vec4f(uv.x, 1.-uv.x, uv.y, 1.-uv.y);
  let k = select(vec4f(1.), saturate(d / max(widths, vec4f(.0001))), widths > vec4f(.0001));
  return k.x * k.y * k.z * k.w;
}`)

// Return coverage and bright edge separately. The edge bypasses tint and custom gain.
const dissolveBand = wgslFn<T.Node[]>(`
fn universalDissolve(noise:f32, u:f32, progress:f32, direction:f32, soft:f32, width:f32)->vec2f {
  let amount = saturate(progress);
  let dirU = select(1.-u, u, direction >= 0.);
  let d = mix(noise, saturate(dirU * .8 + noise * .2), abs(direction));
  let threshold = mix(-soft, 1. + soft, amount);
  let keep = smoothstep(threshold-soft, threshold+soft, d);
  let line = 1. - smoothstep(threshold+soft, threshold+soft+max(width,.001), d);
  return vec2f(keep, keep * line * step(.002, amount));
}`)

const fresnel = wgslFn<T.Node[]>(`
fn universalFresnel(n:vec3f, v:vec3f, invert:f32, power:f32)->f32 {
  let normal = n * inverseSqrt(max(dot(n,n), 1e-20));
  let viewDir = v * inverseSqrt(max(dot(v,v), 1e-20));
  let facing = abs(dot(normal, viewDir));
  return pow(saturate(mix(1.-facing, facing, invert)), power);
}`)

/** Optional project-owned modulation after the main power curve and before
 * ramp, tint and opacity. Sharing this stage keeps UV order, dissolve and
 * output premultiplication in one place. No callbacks enter the asset format. */
export type MainResponse = (sample: Readonly<{ value: Scalar; uv: UV; warp: UV; map: T.Texture }>) => Scalar

export function universalFragment(
  def: Look,
  textures: ReadonlyMap<string, T.Texture>,
  ctx: Surface,
  response?: MainResponse,
): T.Node<'vec4'> {
  validateLook(def)
  if (def.vertex) textureOf(def, textures, 'vertex')
  function input(name: keyof Common) {
    const node = ctx[name]
    check(node?.isNode, child('/materials', def.id) + '/surface/' + name, 'expected a TSL node')
    return node
  }
  const uv0 = input('uv') as UV
  const tint = input('tint') as T.Node<'vec4'>
  const time = input('time') as Scalar
  const controls = 'inputs' in ctx ? ctx.inputs : importedInputs(def, ctx)
  function transform(uv: UV, map: UVTransform): UV {
    return mappedUV(uv, map, time)
  }
  function sample(key: 'main' | 'mask' | 'distort' | 'dissolve', uv: UV): Scalar {
    return texture(textureOf(def, textures, key), uv).r
  }

  // Disabled layers bind no textures or depth inputs.
  const uv = def.main.polar ? (polarUV(uv0) as UV) : uv0
  let warp: UV = vec2(0)
  if (def.distort) {
    const duv = transform(uv, def.distort)
    const noise = vec2(sample('distort', duv), sample('distort', duv.yx.add(0.37)))
    warp = noise.sub(0.5).mul(controls.distortStrength ?? uniform(def.distort.strength))
  }

  const skewed = vec2(uv.x, uv.y.add(uv.x.mul(uniform(def.main.skew))))
  const offset = vec2(controls.uvOffsetU ?? 0, controls.uvOffsetV ?? 0)
  const mainUV = transform(skewed, def.main).add(offset).add(warp)
  const raw = sample('main', mainUV)
    .max(0)
    .pow(controls.mainPower ?? uniform(def.main.power))
  const value = response
    ? response({ value: raw, uv: mainUV, warp, map: textureOf(def, textures, 'main') })
    : raw
  if (response) {
    const path = child('/materials', def.id) + '/main'
    check(value?.isNode, path, 'expected a float response node')
    const type =
      value.nodeType ??
      ('isInputNode' in value && 'value' in value ? T.NodeUtils.getValueType(value.value) : null)
    check(!type || type === 'float', path, 'expected a float response node')
  }
  // The mask and border fade use unmodified UV0, including in polar mode.
  let mask: Scalar = float(1)
  if (def.mask) mask = sample('mask', transform(uv0, def.mask).add(warp.mul(0.5)))
  if (usesEdgeFade(def)) {
    mask = mask.mul(edgeFade(uv0, uniform(new T.Vector4(...def.fadeU, ...def.fadeV))) as Scalar)
  }

  const bright = uniform(new T.Vector4(...def.light))
  const dark = controls.darkColor ?? uniform(new T.Vector3(...def.dark))
  const intensity = controls.intensity ?? uniform(def.intensity)
  const ramp = uniform(new T.Vector2(...def.ramp))
  const weight = smoothstep(ramp.x, ramp.y.max(ramp.x.add(0.001)), value)
  let rgb = mix(dark, controls.lightColor ?? bright.rgb, weight)
    .mul(intensity)
    .mul(controls.gain ?? 1)
    .mul(tint.rgb)
  let alpha = value
    .mul(controls.alphaBoost ?? uniform(def.alphaBoost))
    .saturate()
    .mul(mask)
    .mul(controls.alpha ?? uniform(def.alpha))
    .mul(bright.a)
  if (def.dissolve) {
    const d = def.dissolve
    const noise = sample('dissolve', transform(uv, d).add(warp))
    const progress = uniform(d.amount)
      .add(controls.dissolve ?? 0)
      .add(d.byAlpha ? tint.a.oneMinus() : 0)
    const band = dissolveBand(
      noise,
      uv0.x,
      progress,
      uniform(d.direction),
      controls.dissolveSoftness ?? uniform(d.softness),
      controls.edgeWidth ?? uniform(d.edgeWidth),
    ) as UV
    const edge = controls.edgeColor ?? uniform(new T.Vector3(...d.edgeColor))
    rgb = rgb.add(edge.mul(band.y).mul(intensity))
    alpha = alpha.mul(band.x)
  }
  if (!def.dissolve?.byAlpha) alpha = alpha.mul(tint.a)

  if (def.fresnel) {
    const f = def.fresnel
    const rim = fresnel(
      input('normal'),
      input('view'),
      uniform(Number(f.invert)),
      controls.rimPower ?? uniform(f.power),
    ) as Scalar
    rgb = rgb.add((controls.rimColor ?? uniform(new T.Vector3(...f.color))).mul(rim))
    alpha = alpha.mul(mix(1, rim, controls.rimAlpha ?? uniform(f.alpha)))
  }
  if (def.softDistance !== undefined) {
    const gap = (input('sceneDepth') as Scalar).sub(input('depth') as Scalar)
    alpha = alpha.mul(gap.div(controls.softDistance ?? uniform(def.softDistance)).saturate())
  }
  if (usesNearFade(def)) {
    const near = uniform(new T.Vector2(...def.nearFade))
    alpha = alpha.mul(smoothstep(near.x, near.y, input('depth') as Scalar))
  }
  alpha = alpha.saturate()
  return vec4(rgb.mul(alpha), alpha)
}

/** Textures are keyed by basename. Apply def.queue to the host mesh's renderOrder. */
export function createLook(
  def: Look,
  textures: ReadonlyMap<string, T.Texture>,
  ctx: Surface,
): T.MeshBasicNodeMaterial {
  const output = universalFragment(def, textures, ctx)
  const mat = new T.MeshBasicNodeMaterial()
  mat.name = def.id
  mat.fragmentNode = output
  mat.fog = false
  mat.toneMapped = false
  return applyRenderState(mat, universalRenderState(def))
}
