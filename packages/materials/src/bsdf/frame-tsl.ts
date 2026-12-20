import type { Node } from 'three/webgpu'
import { cameraViewMatrix, faceDirection, float, normalWorld, vec2, vec3 } from 'three/tsl'
import type { MaterialSampler } from '../material-textures.ts'
import type { MaterialContext } from '../program-types.ts'
import { detailBasis, mapAxes, xAxis } from './frame.ts'
import { hasBsdfFrame, type BsdfFrame, type BsdfLocalFrame, type BsdfUVTransform } from './plan.ts'
import type { BsdfScalarReader } from './controls.ts'
import type { ScatteringStack } from './lighting.ts'

type F = Node<'float'>
type U = Node<'vec2'>
type V = Node<'vec3'>
type Texel = Node<'vec4'>
type Frame = BsdfLocalFrame<V, F>
const unit = (v: V, fallback: V) => v.dot(v).greaterThanEqual(1e-12).select(v, fallback).normalize()
const sign = (x: F) => x.lessThan(0).select(float(-1), float(1))
function orthogonal(n: V): V {
  const s = sign(n.z)
  const a = s.add(n.z).reciprocal().negate()
  const k = s.mul(n.x).mul(a)
  return vec3(k.mul(n.x).add(1), k.mul(n.y), s.mul(n.x).negate())
}
function project(t: V, n: V) {
  return unit(t.sub(n.mul(n.dot(t))), orthogonal(n))
}
function mapUV(uv: U, map?: BsdfUVTransform): U {
  if (!map) return uv
  const p = map.scale ? uv.mul(vec2(...map.scale)) : uv
  const c = Math.cos(map.rotation ?? 0),
    s = Math.sin(map.rotation ?? 0)
  const q = map.rotation ? vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c))) : p
  return map.offset ? q.add(vec2(...map.offset)) : q
}
function decode(texel: Texel, map?: BsdfUVTransform) {
  const v = texel.xy.saturate().mul(2).sub(1)
  if (!map) return v
  const [a, b, c, d] = mapAxes(map)
  return vec2(v.dot(vec2(a, b)), v.dot(vec2(c, d)))
}

/** Aliases share a fetch only when both the texture slot and UV expression match. */
export function bsdfInputs(uv: U, sampler: MaterialSampler | undefined, scalar: BsdfScalarReader<F>) {
  const cache = new Map<string, Texel>()
  function read(slot: string, map?: BsdfUVTransform): Texel {
    const key = JSON.stringify([slot, map?.scale, map?.rotation, map?.offset])
    const hit = cache.get(key)
    if (hit) return hit
    const texel = sampler!.sample(slot, mapUV(uv, map))
    cache.set(key, texel)
    return texel
  }
  function resolve(f: BsdfFrame): { frame?: Frame } {
    if (!hasBsdfFrame(f)) return {}
    const { n, t, b } = detailBasis(f)
    let normal: V = vec3(...n)
    if (f.normalMap) {
      const map = f.normalMap,
        sample = read(map.texture, map.uv)
      const v = decode(sample, map.uv)
      const z =
        map.encoding === 'rg' ? v.dot(v).oneMinus().max(0).sqrt() : sample.z.saturate().mul(2).sub(1).max(0)
      const scale = scalar(map.scale ?? 1, 'normalScale')
      const p = vec3(...t)
        .mul(v.x)
        .add(vec3(...b).mul(v.y))
        .mul(scale)
        .add(normal.mul(z))
      normal = unit(vec3(p.xy, p.z.max(0)), normal)
    }
    const a = project(vec3(...(f.tangent ?? xAxis)).normalize(), normal),
      side = normal.cross(a)
    let anisotropy = scalar(f.anisotropy ?? 0)
    let axis = a
    if (f.tangentMap) {
      const map = f.tangentMap,
        sample = read(map.texture, map.uv)
      const v = decode(sample, map.uv)
      axis = unit(a.mul(v.x).add(side.mul(v.y)), a)
      if (map.strengthChannel) anisotropy = anisotropy.mul(sample[map.strengthChannel].saturate())
    }
    if (f.rotation !== undefined) {
      const angle = scalar(f.rotation, 'rotation')
      axis = axis.mul(angle.cos()).add(normal.cross(axis).mul(angle.sin()))
    }
    return { frame: { normal, tangent: axis, anisotropy } }
  }
  return { read, resolve }
}

/** Solve the UV Jacobian on the displaced surface. Normalize each screen
 * derivative pair by a shared factor so the fallback threshold is independent
 * of pixel footprint. Both rows may be flipped on a mirrored island. */
function hostBasis({ position, uv }: MaterialContext, explicit?: Texel) {
  const n = normalWorld
  let t: V, hand: F
  if (explicit) {
    t = project(explicit.xyz, n)
    // The material has already flipped its normal on a back face. Preserve
    // the same texture-space +V direction as the derivative path.
    hand = sign(explicit.w).mul(faceDirection)
  } else {
    const dx = position.dFdx(),
      dy = position.dFdy(),
      du = uv.dFdx(),
      dv = uv.dFdy()
    const pScale = dx.length().max(dy.length()).max(1e-20)
    const uvScale = du.length().max(dv.length()).max(1e-20)
    const x = dx.div(pScale),
      y = dy.div(pScale)
    const u = du.div(uvScale),
      v = dv.div(uvScale)
    const det = u.x.mul(v.y).sub(u.y.mul(v.x))
    const raw = x.mul(v.y).sub(y.mul(u.y)).mul(sign(det))
    const other = y.mul(u.x).sub(x.mul(v.x)).mul(sign(det))
    const valid = det.abs().greaterThan(1e-7).and(raw.cross(other).length().greaterThan(1e-12))
    t = valid.select(project(raw, n), orthogonal(n))
    hand = valid.select(sign(n.cross(t).dot(other)), float(1))
  }
  const b = n.cross(t).mul(hand)
  return (v: V) => t.mul(v.x).add(b.mul(v.y)).add(n.mul(v.z)).transformDirection(cameraViewMatrix)
}

/** Frame averaging takes place before this conversion, in host UV space.
 * One shared basis suffices even when maps use different tiling transforms. */
export function applyBsdfBasis(stack: ScatteringStack, context: MaterialContext, tangent?: Texel) {
  const boundaries = [stack.base, ...stack.layers.map(l => l.optical)]
  if (stack.transmission) {
    // An inner coat may have been folded into the reflector. It still
    // attenuates the single exit ray along its own resolved normal.
    boundaries.push(stack.transmission.base, ...stack.transmission.merged.map(l => l.optical))
  } else if (stack.emission) {
    // The same coat normals route emitted light even without a volume.
    for (const l of stack.emission.merged) if (l.kind === 'coat') boundaries.push(l.optical)
  }
  if (!boundaries.some(s => s.frame)) return stack
  const toView = hostBasis(context, tangent)
  type Frame = NonNullable<(typeof boundaries)[number]['frame']>
  const transformed = new Map<Frame, Frame>()
  for (const s of boundaries)
    if (s.frame) {
      const local = s.frame
      let resolved = transformed.get(local)
      if (!resolved) {
        resolved = {
          normal: toView(local.normal),
          tangent: toView(local.tangent),
          anisotropy: local.anisotropy,
        }
        transformed.set(local, resolved)
      }
      s.frame = resolved
    }
  return stack
}
