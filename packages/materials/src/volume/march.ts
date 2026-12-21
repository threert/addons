import { Vector3, type Node } from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  cameraNear,
  cameraFar,
  float,
  mix,
  screenUV,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { checkedSample, type SceneInputs } from '../scene/inputs.ts'
import { declaredType } from '../program-inputs.ts'
import type { VolumeBounds, VolumeValues } from './profile.ts'

type F = Node<'float'>
type V = Node<'vec3'>

/** Normalized world axes, no implicit derivatives. Use explicit level zero inside a dynamic loop.
 * R = density, G = heat, B = emissive tracer, A = occupied fraction (zero in open space). */
export interface VolumeField extends VolumeBounds {
  sample(uvw: V): Node<'vec4'>
}

export function createVolumeUniforms() {
  const u = {
    min: uniform(new Vector3()),
    max: uniform(new Vector3()),
    steps: uniform(0, 'int'),
    shadowSteps: uniform(0, 'int'),
    pointShadowSteps: uniform(0, 'int'),
    emissionSteps: uniform(0, 'int'),
    pointPosition: uniform(new Vector3()),
    pointIntensity: uniform(new Vector3()),
    pointRadius: uniform(0),
    densityScale: uniform(0),
    extinction: uniform(0),
    temperatureScale: uniform(0),
    anisotropy: uniform(0),
    albedo: uniform(new Vector3()),
    emission: uniform(new Vector3()),
    flame: uniform(new Vector3()),
    hot: uniform(new Vector3()),
    ambient: uniform(new Vector3()),
    lightColor: uniform(new Vector3()),
    lightDirection: uniform(new Vector3()),
  }
  function set(values: VolumeValues) {
    for (const k of [
      'steps',
      'shadowSteps',
      'pointShadowSteps',
      'emissionSteps',
      'pointRadius',
      'densityScale',
      'extinction',
      'temperatureScale',
      'anisotropy',
    ] as const) {
      u[k].value = values[k]
    }
    for (const k of [
      'albedo',
      'emission',
      'flame',
      'hot',
      'ambient',
      'lightColor',
      'lightDirection',
      'pointPosition',
      'pointIntensity',
    ] as const) {
      u[k].value.set(...values[k])
    }
    u.lightDirection.value.normalize()
  }
  function bounds(b: VolumeBounds) {
    u.min.value.set(...b.min)
    u.max.value.set(...b.max)
  }
  return { u, set, bounds }
}

// At a parallel slab, neither 0/0 nor zero times infinity may enter a shader.
// Explicit near/far sentinels allow a ray to lie exactly on a box face.
function slab(o: F, d: F, lo: F, hi: F) {
  const parallel = d.abs().lessThan(1e-12)
  const safe = parallel.select(float(1), d)
  const a = lo.sub(o).div(safe),
    b = hi.sub(o).div(safe)
  const outside = o.lessThan(lo).or(o.greaterThan(hi))
  return {
    near: parallel.select(outside.select(float(1e30), float(-1e30)), a.min(b)),
    far: parallel.select(float(1e30), a.max(b)),
  }
}
function clip(o: V, d: V, lo: V, hi: V) {
  const x = slab(o.x, d.x, lo.x, hi.x),
    y = slab(o.y, d.y, lo.y, hi.y),
    z = slab(o.z, d.z, lo.z, hi.z)
  return { near: x.near.max(y.near).max(z.near).max(0), far: x.far.min(y.far).min(z.far) }
}

// Reconstruct an off-axis perspective or orthographic ray. Parameterize it by
// axial depth first, then convert depth to metres travelled along the ray.
function cameraRay(scene: SceneInputs) {
  const q = scene.screenUV ?? screenUV
  const type = declaredType(q)
  if (!q?.isNode || (type && type !== 'vec2')) throw new TypeError('screenUV must be a vec2 node')
  const depth = checkedSample(
    scene.sceneDepth ?? (scene.sampleSceneDepth ? scene.sampleSceneDepth(q) : cameraFar),
    'float',
  )
  const ndc = q.mul(2).sub(1)
  function eye(z: number) {
    const h = cameraProjectionMatrixInverse.mul(vec4(ndc.x, ndc.y.negate(), z, 1))
    return h.xyz.div(h.w)
  }
  const a = eye(0.25),
    b = eye(0.75)
  const perDepth = b.sub(a).div(a.z.sub(b.z))
  const near = a.add(perDepth.mul(cameraNear.add(a.z)))
  const v = cameraWorldMatrix.mul(vec4(perDepth, 0)).xyz
  return {
    origin: cameraWorldMatrix.mul(vec4(near, 1)).xyz,
    direction: v.normalize(),
    limit: depth.min(cameraFar).sub(cameraNear).mul(v.length()),
  }
}

// Stable loss for optically thin cells. This polynomial also gives the
// source integral divided by distance when extinction is exactly zero.
function thin(tau: F) {
  return tau
    .mul(1 / 6)
    .sub(0.5)
    .mul(tau)
    .add(1)
}
function loss(tau: F) {
  return tau.lessThan(0.01).select(tau.mul(thin(tau)), tau.negate().exp().oneMinus())
}
function integral(tau: F) {
  return tau.lessThan(0.01).select(thin(tau), tau.negate().exp().oneMinus().div(tau.max(1e-8)))
}

export function volumeFragment(
  field: VolumeField,
  scene: SceneInputs,
  u: ReturnType<typeof createVolumeUniforms>['u'],
) {
  const { origin, direction, limit } = cameraRay(scene)
  const { near, far } = clip(origin, direction, u.min, u.max)
  const distance = far.min(limit).sub(near)
  const stride = distance.div(float(u.steps))
  const size = u.max.sub(u.min)
  const sample = (p: V) => {
    const result = field.sample(p.sub(u.min).div(size).saturate())
    const type = declaredType(result)
    if (!result?.isNode || (type && type !== 'vec4'))
      throw new TypeError('VolumeField.sample must return a vec4 node')
    return result.toVar()
  }
  const density = (s: Node<'vec4'>) => s.r.max(0).mul(u.densityScale).mul(s.a.saturate().oneMinus())
  const g = u.anisotropy,
    square = g.mul(g)
  const emission = (s: Node<'vec4'>, rho: F) => {
    const tracer = s.b.max(0).mul(s.a.saturate().oneMinus())
    const fire = mix(u.flame, u.hot, s.g.mul(u.temperatureScale).saturate()).mul(tracer)
    return u.emission.mul(rho).add(fire)
  }
  // Both the incoming and outgoing directions are reversed in this dot product.
  function phase(toward: V) {
    const cosine = toward.dot(direction).clamp(-1, 1)
    const base = square.add(1).sub(g.mul(cosine).mul(2)).max(1e-5)
    return square.oneMinus().div(base.mul(base.sqrt()).mul(4 * Math.PI))
  }
  const sunlight = u.lightColor.mul(phase(u.lightDirection))
  const cast = u.shadowSteps.greaterThan(0).and(u.lightColor.dot(u.albedo).greaterThan(0))
  const point = u.pointIntensity.dot(u.albedo).greaterThan(0)
  const scatter = u.emissionSteps.greaterThan(0).and(u.albedo.dot(u.albedo).greaterThan(0))

  function opticalDepth(p: V, toward: V, steps: Node<'int'>, limit?: F) {
    const tau = float(0).toVar()
    const exit = clip(p, toward, u.min, u.max).far.max(0)
    const step = (limit ? exit.min(limit) : exit).div(float(steps).max(1)).toVar()
    Loop(steps, ({ i }) => {
      const q = p.add(toward.mul(float(i).add(0.5).mul(step)))
      tau.addAssign(density(sample(q)).mul(step).mul(u.extinction))
      If(tau.greaterThan(80), () => {
        Break()
      })
    })
    return tau
  }

  // Six deterministic directions approximate the integral over the sphere.
  // Normalize their HG weights so constant incoming radiance stays constant
  // even with a strongly forward phase. Each probe transports emission only.
  function incidentEmission(p: V) {
    const sum = vec3(0).toVar()
    const weight = float(0).toVar()
    Loop(6, ({ i }) => {
      const positive = i.lessThan(3)
      const axis = i
        .equal(0)
        .or(i.equal(3))
        .select(
          vec3(1, 0, 0),
          i
            .equal(1)
            .or(i.equal(4))
            .select(vec3(0, 1, 0), vec3(0, 0, 1)),
        )
      const toward = axis.mul(positive.select(float(1), float(-1))).toVar()
      const span = positive.select(u.max.sub(p), p.sub(u.min))
      const step = axis.dot(span).max(0).div(float(u.emissionSteps).max(1)).toVar()
      const incoming = vec3(0).toVar()
      const depth = float(0).toVar()
      Loop(u.emissionSteps, ({ i: j }) => {
        const q = p.add(toward.mul(float(j).add(0.5).mul(step)))
        const s = sample(q)
        const rho = density(s).toVar()
        const tau = rho.mul(u.extinction).mul(step)
        incoming.addAssign(emission(s, rho).mul(depth.negate().exp()).mul(step).mul(integral(tau)))
        depth.addAssign(tau)
        If(depth.greaterThan(80), () => {
          Break()
        })
      })
      const w = phase(toward)
      sum.addAssign(incoming.mul(w))
      weight.addAssign(w)
    })
    return sum.div(weight.max(1e-8))
  }

  return Fn(() => {
    const radiance = vec3(0).toVar()
    const total = float(0).toVar()
    If(distance.greaterThan(0), () => {
      Loop(u.steps, ({ i }) => {
        const t = near.add(float(i).add(0.5).mul(stride))
        const p = origin.add(direction.mul(t)).toVar()
        const s = sample(p)
        const rho = density(s).toVar()
        const sigma = u.extinction.mul(rho)
        const tau = stride.mul(sigma)
        const light = sunlight.toVar()
        If(cast.and(sigma.greaterThan(0)), () => {
          light.mulAssign(opticalDepth(p, u.lightDirection, u.shadowSteps).negate().exp())
        })
        If(point.and(sigma.greaterThan(0)), () => {
          const delta = u.pointPosition.sub(p)
          const d = delta.length().toVar()
          const toward = delta.div(d.max(1e-12)).toVar()
          const shadow = float(0).toVar()
          If(u.pointShadowSteps.greaterThan(0).and(d.greaterThan(0)), () => {
            shadow.assign(opticalDepth(p, toward, u.pointShadowSteps, d))
          })
          const angular = mix(float(1 / (4 * Math.PI)), phase(toward), d.div(u.pointRadius).saturate())
          const radius = d.max(u.pointRadius)
          light.addAssign(u.pointIntensity.mul(angular).mul(shadow.negate().exp()).div(radius.mul(radius)))
        })
        If(scatter.and(sigma.greaterThan(0)), () => {
          light.addAssign(incidentEmission(p))
        })
        const scattering = light.add(u.ambient).mul(u.albedo).mul(sigma)
        const source = emission(s, rho).add(scattering)
        radiance.addAssign(source.mul(total.negate().exp()).mul(stride).mul(integral(tau)))
        total.addAssign(tau)
        // Less than 2e-35 transmittance remains, even before multiplying the next cell.
        If(total.greaterThan(80), () => {
          Break()
        })
      })
    })
    return vec4(radiance, loss(total))
  })()
}
