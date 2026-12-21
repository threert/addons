import type { Phases } from '../../shared/cosmic/common.ts'
import * as T from 'three/webgpu'
import {
  cameraPosition,
  cameraViewMatrix,
  cameraWorldMatrix,
  modelWorldMatrixInverse,
  normalWorld,
  positionGeometry,
  positionWorld,
  positionView,
  sampler,
  screenCoordinate,
  texture,
  texture3D,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl'
import { buildPaths, locate, type Take } from '../../stage/frontier/paths.ts'
import {
  bytes,
  type Cast,
  clamp,
  code,
  deg,
  dice,
  lerp,
  type RGB,
  smooth,
  TAU,
  v3,
} from '../../shared/cosmic/common.ts'
import { integrate, locateOrbit, type Orbits } from './orbits.ts'
import { core, disc } from './quasar.ts'
import { cloud } from '../../shared/cosmic/volume.ts'
import { optics, type OpticalState } from '../../shared/cosmic/lens.ts'
import { holeParticles } from '../../shared/cosmic/particles.ts'
import { quasarLights } from '../../shared/cosmic/light.ts'
import { palm } from '../../shared/cosmic/palm.ts'

import { imprint } from './scar.ts'
const scale = 1.9
const angle = code(`
fn quasarAxis(pole:vec3f)->vec3f{
  return vec3f(pole.xy*inverseSqrt(max(1e-6,dot(pole.xy,pole.xy))),1.-smoothstep(.33,.84,abs(pole.z)));
}
`)
const tiltGas = code(`
fn quasarTilt(p:vec3f,view:vec3f)->vec3f{
  let ex=vec3f(.9945,0.,-.1045);
  let ey=vec3f(-.0207,.9803,-.1966);
  let normal=normalize(cross(ex,ey));
  let signZ=vec3f(1.,1.,-1.);
  let eye=normalize(view*signZ+1e-6);
  let tilt=dot(normal,eye);
  let radial=normalize(eye-normal*tilt+1e-6);
  let bias=max(0.,tilt+.122)*(1.-smoothstep(.045,.39,tilt));
  let gas=(ex*p.x+ey*p.y)*1.16;
  return signZ*(gas+normal*(bias*dot(radial,gas)));
}
`)
const rockShade = code(`
fn quasarFragment(world:vec3f,surf:vec3f,cam:vec3f,center:vec3f,state:vec4f)->vec3f{
  let faceted=normalize(cross(dpdy(world),dpdx(world)));
  let sn=normalize(surf);
  let n=normalize(mix(sn,select(faceted,-faceted,dot(sn,faceted)<0.),.85));
  let v=normalize(cam-world);
  let d=length(center-world);
  let l=(center-world)/max(d,1e-3);
  let lit=smoothstep(-.08,.45,dot(n,l));
  let spec=pow(saturate(dot(n,normalize(l+v))),24.)*lit;
  let rim=pow(1.-saturate(dot(sn,v)),3.)*saturate(dot(sn,l)*.5+.6);
  let light=vec3f(.62,.42,1.6)*saturate(state.x)*state.y/(1.+.03*d*d);
  let up=n.y*.5+.5;
  let sky=mix(vec3f(.015,.018,.03),vec3f(.34,.42,.55),up*up)*.75;
  let front=saturate(dot(n,v))*.10;
  let base=vec3f(.033105,.033105,.050876);
  return base*(sky+front+light*lit*19.2)+light*(rim*1.6+spec*2.5);
}
`)

function drive(t: number, ph: Phases) {
  const a = Math.max(0, t - ph.open)
  const s = clamp((t - ph.surge) / 1.3),
    c = clamp((t - ph.collapse) / 0.45)
  const e = s * s,
    o = clamp(a / 0.35)
  const open =
    t >= ph.collapse
      ? 1 - c * c
      : t >= ph.surge
        ? 1 + 0.06 * e
        : 1 + 0.22 * Math.sin(o * Math.PI) - (1 - o) ** 3
  const energy =
    t >= ph.collapse
      ? 1 + 1.1 * (1 + 0.6 * c)
      : t >= ph.surge
        ? 1 + 1.1 * e + 0.08 * Math.sin((t - ph.surge) * 14) * s
        : 1 + 0.9 * (1 - o) + 0.05 * Math.sin(a * 5.3)
  const spin = t >= ph.collapse ? 1 + 2.2 * (1 + 2 * c) : 1 + 2.2 * e
  return { open, energy, spin, c, shrink: 1 - 0.7 * c * c }
}

// Integrate BlackHoleRocks at the take's original 60 Hz. Scrubbing can seek
// into any of the 56 independent radial orbits without accumulating drift.
function rubble(
  cast: Cast,
  source: Uint8Array[],
  center: T.Vector3,
  rot: T.Quaternion,
  ph: Phases,
  state: T.Node,
  orbits?: Orbits,
) {
  const rockScale = cast.host.params.rockScale ?? 1
  const mat = cast.material(
    'BlackHole | tidal rock',
    rockShade(positionWorld, normalWorld, cameraPosition, uniform(center), state),
    'solid',
  )
  const meshes = source.map(raw => {
    const geo = cast.hold(new T.BufferGeometry())
    const data = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
    const stream = new T.InterleavedBuffer(data, 6)
    geo.setAttribute('position', new T.InterleavedBufferAttribute(stream, 3, 0))
    geo.setAttribute('normal', new T.InterleavedBufferAttribute(stream, 3, 3))
    const tris: number[] = []
    for (let i = 0; i < stream.count; i += 3) tris.push(i + 1, i, i + 2)
    geo.setIndex(tris)
    geo.scale(1, 1, -1)
    const chunks = cast.hold(new T.InstancedMesh(geo, mat, 60))
    chunks.count = 0
    chunks.name = 'BlackHole | orbital basalt'
    chunks.position.copy(center)
    chunks.quaternion.copy(rot)
    chunks.scale.setScalar(scale)
    if (orbits) {
      chunks.position.fromArray(orbits.origin)
      chunks.quaternion.fromArray(orbits.tilt).normalize()
      chunks.scale.fromArray(orbits.size)
      chunks.scale.z *= -1
    }
    chunks.frustumCulled = false
    cast.root.add(chunks)
    return chunks
  })
  const rng = dice(8715)
  const axis = () => {
    const y = rng(-1, 1),
      a = rng(0, TAU),
      r = Math.sqrt(1 - y * y)
    return v3(r * Math.cos(a), y, -r * Math.sin(a))
  }
  const parts = orbits
    ? orbits.first.map(p => {
        const mesh = meshes[p.mesh]
        const ax = v3().fromArray(p.axis).normalize()
        const start = new T.Quaternion().fromArray(p.orientation).normalize()
        const samples = integrate(orbits, p, orbits.delay)
        return { mesh, index: mesh.count++, ax, start, h: p.height, samples }
      })
    : Array.from({ length: 56 }, () => {
        const mesh = meshes[Math.floor(rng(0, 3))]
        const k = Math.sqrt(rng()),
          orb = lerp(2.4, 7, k),
          from = rng(13, 22)
        let theta = rng(0, TAU),
          tumble = 0
        const h = rng(-0.22, 0.22),
          delay = rng(0, 0.55),
          size = lerp(0.3, 1.3, rng() ** 2.2)
        const ax = axis(),
          start = new T.Quaternion().setFromAxisAngle(axis(), rng(0, TAU))
        const samples = Array.from({ length: Math.ceil((ph.silent - ph.open) * 60) + 2 }, (_, i) => {
          const t = i / 60,
            a = clamp((t - delay) / 0.75)
          const { spin, c } = drive(ph.open + t, ph)
          const pull = clamp(1.6 * c - 0.6 * k),
            keep = 1 - pull * pull
          const r = lerp(from, orb, 1 - (1 - a) ** 3) * keep
          theta += (deg * 150 * spin * (1 + pull * 4)) / Math.max(r, 0.6) ** 1.15 / 60
          tumble += (deg * 70 * (0.5 + size) * (1 + pull * 3)) / 60
          return { r, theta, tumble, size: size * clamp(a * 4) * keep }
        })
        return { mesh, index: mesh.count++, ax, start, h, samples }
      })
  const obj = new T.Object3D()
  cast.layers.push(({ t }) => {
    const active = t >= ph.open && t < ph.silent
    for (const mesh of meshes) mesh.visible = active
    if (!active) return
    const f = (t - ph.open) * 60
    const { i, u } = orbits
      ? locateOrbit(orbits, t + cast.offset)
      : { i: Math.floor(f), u: f - Math.floor(f) }
    for (const piece of parts) {
      const a = piece.samples[i],
        b = piece.samples[i + 1]
      const r = lerp(a.r, b.r, u),
        theta = lerp(a.theta, b.theta, u)
      obj.position.set(Math.cos(theta) * r, piece.h * r, -Math.sin(theta) * r)
      obj.quaternion.setFromAxisAngle(piece.ax, lerp(a.tumble, b.tumble, u)).multiply(piece.start)
      obj.scale.setScalar(Math.max(0.00001, lerp(a.size, b.size, u) * rockScale))
      obj.updateMatrix()
      piece.mesh.setMatrixAt(piece.index, obj.matrix)
    }
    for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true
  })
  return meshes.map(o => o.geometry)
}

export async function singularity(
  cast: Cast,
  take: Take & { orbits?: Orbits; optics?: OpticalState[]; scales?: Record<string, number> },
) {
  const { params } = cast.host
  // Use the same horizon in the camera-facing pupil, the physical disk's
  // occlusion test and the fragments consumed behind the pupil.
  const horizonRadius = 2.06 * (params.horizonSize ?? 1)
  const diskGlow = uniform(params.diskGlow ?? 1),
    diskSpeed = params.diskSpeed ?? 1
  const novaSize = params.novaSize ?? 1
  const path = buildPaths('hole', 'standard', take).paths[0]
  const phase = (name: string) => Math.round(take.stages.find(s => s.stage === name)!.age * 60) / 60
  const ph: Phases = {
    open: phase('Hold'),
    surge: phase('Surge'),
    collapse: phase('Collapse'),
    silent: phase('Silence'),
    blast: phase('Done'),
  }
  const [lines, streak, veins, scar, smoke, stones, bed] = await Promise.all([
    cast.texture('FlowLines'),
    cast.texture('FlowStreak'),
    cast.texture('BHVeins'),
    cast.texture('GroundScar'),
    cast.noise3D('VesperNoise', true),
    Promise.all(['A', 'B', 'C'].map(k => bytes('BHRock_' + k + '.bin'))),
    bytes('SwirlBed.bin'),
  ])
  const center = path.goal,
    from = path.from!,
    dir = center.clone().sub(from)
  const rot = new T.Quaternion().setFromEuler(
    new T.Euler(-4 * deg, -Math.atan2(dir.x, -dir.z), 12 * deg, 'YXZ'),
  )
  const gasFrame = rot.clone().multiply(new T.Quaternion().setFromAxisAngle(v3(1), -Math.PI / 2))
  const pole = uniform(v3(-0.1024, -0.1977, 0.975).applyQuaternion(gasFrame))
  const state = uniform(new T.Vector4()),
    sphere = uniform(new T.Vector4(center.x, center.y, center.z, 0))
  const contraction = uniform(0),
    coords = uv().mul(2).sub(1)
  const axis = angle(cameraViewMatrix.mul(vec4(pole, 0)).xyz)
  const flow = texture(streak)
  const exposedWater = imprint(cast, ph, scar, scale, bed)
  const horizon = cast.material(
    'Quasar | event horizon',
    core(coords, axis, cameraPosition, state, contraction, exposedWater, flow, texture(veins), sampler(flow)),
  )
  horizon.positionNode = cameraWorldMatrix.mul(vec4(positionGeometry.xy, 0, 0)).xyz
  const shape = new T.PlaneGeometry(1, 1)
  const pupil = cast.mesh(shape, horizon, 250)
  pupil.position.copy(center)
  const gas = cast.material(
    'Quasar | photosphere',
    disc(
      coords,
      positionWorld,
      cameraPosition,
      state,
      sphere,
      exposedWater,
      diskGlow,
      flow,
      texture(lines),
      sampler(flow),
    ),
    'add',
  )
  gas.positionNode = tiltGas(
    positionGeometry,
    modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz,
  ) as RGB
  const ring = cast.mesh(shape, gas, 260)
  ring.position.copy(center)
  ring.quaternion.copy(gasFrame)
  const anchor = palm(cast, path, ph, streak, veins)
  const rockShapes = rubble(cast, stones, center, rot, ph, state, take.orbits)

  const ashAge = uniform(0),
    radius = uniform(1),
    ashCenter = uniform(center.clone()),
    mist = texture3D(smoke)
  const ray = positionWorld.sub(cameraPosition)
  const flip = vec3(1, 1, -1)
  const distance = cast.eye.mul(ray.length()).div(positionView.z.negate().max(0.001))
  const ash = cast.material(
    'Quasar | ash',
    cloud(
      ray.normalize().mul(flip),
      ashCenter.sub(cameraPosition).mul(flip),
      radius,
      ashAge,
      distance,
      screenCoordinate,
      mist,
      sampler(mist),
    ),
  )
  ash.depthTest = false
  ash.side = T.BackSide
  const nova = cast.mesh(new T.BoxGeometry(2, 2, 2), ash, 30)
  const opticsPass = optics(cast, take.optics),
    pos = v3(),
    lights = quasarLights(cast, ph, from, center)
  const clock = [0]
  for (let i = 1; i <= 300; i++) clock.push(clock[i - 1] + drive(ph.open + i / 60, ph).spin / 60)
  const pulse = 1 - clamp((cast.at(ph.open).hero.distanceTo(center) - 15) / 75)
  const blastFall = 1 - clamp((cast.at(ph.blast).hero.distanceTo(center) - 20) / 90)
  const settings = cast.host.root.userData
  const initialBloom = settings.bloom
  cast.hold({
    dispose() {
      if (initialBloom === undefined) delete settings.bloom
      else settings.bloom = initialBloom
    },
  })
  cast.layers.push(f => {
    const t = f.t,
      b = t - ph.blast,
      phaseTime = t - ph.open
    const { open, energy, c, shrink } = drive(t, ph)
    // The hot disk is narrow. Reduce its contribution to the full-frame
    // bloom while the dark horizon is open, then restore the blast glare.
    const sustained = smooth(0.105, 0.29, phaseTime) * (1 - smooth(0.15, 0.72, c))
    settings.bloom = 0.107 - 0.074 * sustained
    const idx = clamp(phaseTime / 4.95) * 297,
      n = Math.floor(idx)
    state.value.set(open, energy, horizonRadius, 8.75 + diskSpeed * lerp(clock[n], clock[n + 1], idx - n))
    contraction.value = c
    const hidden = t < ph.open || t >= ph.silent || open <= 0.001
    pupil.visible = ring.visible = !hidden
    pupil.scale.setScalar(11 * scale * shrink)
    ring.scale.setScalar(22 * scale * shrink)
    const h = 1.1 * scale * shrink * open
    sphere.value.w = h * horizonRadius
    nova.visible = b >= 0 && b < 1.68
    if (nova.visible) {
      const age = b + 1 / 60
      ashAge.value = age
      radius.value = scale * 29 * (0.044 + 0.184 * (1 - 2 ** (-6.7 * age)) + 0.026 * age) * novaSize
      nova.scale.setScalar(radius.value)
      nova.position.copy(center)
      nova.position.y += scale * 29 * 0.037 * b * b
      ashCenter.value.copy(nova.position)
    }
    lights(t, anchor.seed, anchor.position)
    if (t < 0) {
      const held = t + cast.offset
      const size = 0.38 * lerp(0.4, 1.18, clamp(held / 0.5))
      opticsPass(f, anchor.position, size, 0.38, 0.38 * 1.35, 1, 0, anchor.position, -1, 0, 0, 1)
    } else if (t < ph.open) {
      const prior = cast.at(Math.max(0, t - 1 / 60)).marks?.center
      if (prior && prior.lengthSq() > 0.01) pos.copy(prior)
      else locate(path, Math.max(0, t - 1 / 60), pos)
      const first = t < 1 / 60
      opticsPass(
        f,
        pos,
        first ? 0.38 * 1.18 : 0.5 * scale,
        first ? 0.38 : 0.38 * 1.3,
        0.38 * (first ? 1.35 : 1.6),
        1,
        0,
        from,
        0.016667 + t + 0.036 * smooth(0, 0.045, t),
        8,
        0.08,
        0.4,
      )
    } else if (b < 0) {
      const ramp = smooth(0, 0.74, c),
        tail = 1 - smooth(0.73, 1, c),
        peak = clamp(energy - 1)
      const reach = lerp(h, 1.1 * scale * 1.06 * (1.66 - 0.56 * ramp) * tail, ramp) * 1.8 * 1.37
      opticsPass(
        f,
        center,
        reach,
        hidden ? 0 : clamp(open * 1.5) * lerp(0.69, 0.81, peak),
        0.55 * clamp(open) * lerp(0.135, 0.215, peak),
        1.43,
        ramp,
        center,
        phaseTime + 1 / 60 + 0.135 * smooth(0, 0.035, phaseTime),
        scale * 12,
        0.09,
        0.7,
        0.45 * pulse,
        0.45,
      )
    } else
      opticsPass(
        f,
        center,
        0,
        0,
        0,
        1,
        0,
        center,
        b + 1 / 60 + 0.222 * smooth(0, 0.05, b),
        16 * scale * 1.4,
        0.14,
        0.8,
        0.8 * blastFall,
        0.7,
      )
  })
  await holeParticles(cast, path, ph, rot, rockShapes, veins, anchor, take.scales)
}
