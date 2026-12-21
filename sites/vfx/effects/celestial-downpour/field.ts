import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  cameraWorldMatrix,
  modelWorldMatrixInverse,
  normalMap,
  normalWorld,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  sampler,
  screenCoordinate,
  texture,
  texture3D,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { buildPaths, locate, type Take } from '../../stage/frontier/paths.ts'
import { loadStone } from '../../stage/frontier/geometry.ts'
import {
  bytes,
  type Cast,
  clamp,
  code,
  deg,
  type RGB,
  smooth,
  TAU,
  tick,
  up,
  v3,
  mapUV,
} from '../../shared/cosmic/common.ts'
import { wind, crust } from './plasma.ts'
import { gas } from '../../shared/cosmic/volume.ts'
import { debris } from './wake.ts'
import { optics } from '../../shared/cosmic/lens.ts'
import { basins } from './basin.ts'
import { mist } from './mist.ts'
import { impacts } from '../../shared/cosmic/particles.ts'
import { lighting } from '../../shared/cosmic/light.ts'
import { gauze } from './veil.ts'

const airSkin = code(`
fn bolideMantle(q:vec4f,st:vec4f,tailScale:f32,jet:texture_2d<f32>,smp:sampler)->vec3f{
  let z=q.y;
  let a=q.x*6.2831853;
  let rad=vec2f(-cos(a),sin(a));
  let w=smoothstep(-.6,3.,z);
  let n=textureSampleLevel(jet,smp,vec2f(.040*z-1.89*st.x+st.y,q.x+.14*st.y),3.);
  let throat=exp2(-.213*max(0.,z-.58));
  var flow=select(.22+.82*throat,.085+.94*throat,q.z<1.5);
  flow=select(flow,1.,q.z<.5);
  let wobble=select(select(.44,.13,q.z<1.5),.07,q.z<.5);
  var r=q.w*flow+(n.b-.5)*w*wobble*sqrt(flow);
  if(q.z>2.5){
    r=q.w+(.026+.13*smoothstep(.2,4.1,z))*(n.b-.5)*smoothstep(0.,.76,z+1.91);
  }
  return vec3f(rad*r,z+max(0.,z-1.6)*(tailScale-1.));
}
`)

// Four separate, closed angular sweeps. The flow field moves the knots but
// leaves both the shock standoff distance and the impact axis intact.
function mantle(tailScale: number) {
  const verts: number[] = [],
    index: number[] = [],
    data: number[] = [],
    normal: number[] = [],
    age: number[] = []
  function shell(layer: number, sides: number, steps: number, start: number, end: number) {
    for (let j = 0; j <= steps; j++) {
      const u = j / steps
      const z = start + (end - start) * (layer === 0 || layer === 3 ? u * u : u)
      let r: number
      if (layer === 0) r = 1.075 * Math.sqrt(1 - Math.exp(-2.03 * (z - start))) + 0.056 * Math.max(0, z + 0.2)
      else if (layer === 1) r = 0.91 * Math.sqrt(1 - Math.exp(-2.8 * (z - start))) * (1 - 0.69 * u ** 1.35)
      else if (layer === 2) r = (1.06 + 0.33 * Math.sin(u * 3.1)) * (1 - 0.31 * u)
      else r = 1.31 * Math.sqrt(1 - Math.exp(-1.48 * (z - start))) + 0.094 * Math.max(0, z + 1.06)
      const slope =
        layer === 0
          ? 0.056 + (1.17 * Math.exp(-2.03 * (z + 1.66))) / Math.max(0.035, r)
          : layer === 3
            ? (1.27 * Math.exp(-1.48 * (z + 1.91))) / Math.max(0.013, r) + 0.094 * +(z >= -1.06)
            : 0.06
      for (let i = 0; i <= sides; i++) {
        const a = (TAU * i) / sides,
          k = verts.length / 3
        const x = -Math.cos(a),
          y = Math.sin(a)
        // Mirror the shader stretch for frustum culling, but keep local
        // texture coordinates and the bow shock anchored to the meteor.
        verts.push(r * x, r * y, z + Math.max(0, z - 1.6) * (tailScale - 1))
        data.push(i / sides, z, layer, r)
        age.push(u)
        const weight = 1 / Math.hypot(1, slope)
        normal.push(weight * x, weight * y, -slope * weight)
        if (i && j) index.push(k - sides - 2, k, k - sides - 1, k - sides - 2, k - 1, k)
      }
    }
  }
  shell(0, 64, 68, -1.66, 6.15)
  shell(1, 32, 78, 0.16, 17.8)
  shell(2, 48, 88, -0.56, 14.36)
  shell(3, 64, 56, -1.91, 5.45)
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', mapUV(verts, 3))
  geo.setAttribute('normal', mapUV(normal, 3))
  geo.setAttribute('mantle', mapUV(data, 4))
  geo.setAttribute('axialAge', mapUV(age, 1))
  geo.setIndex(index)
  return geo
}
const orient = (axis: T.Vector3) => {
  const x = v3().crossVectors(up, axis).normalize()
  const y = v3().crossVectors(axis, x)
  return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, axis))
}

export async function starfall(cast: Cast, take: Take) {
  const { params } = cast.host
  const heat = params.meteorHeat ?? 1,
    tailScale = params.wakeLength ?? 1,
    glow = params.wakeGlow ?? 1
  const plumeSize = params.plumeSize ?? 1,
    craterSize = params.craterSize ?? 1
  const heatNode = uniform(heat),
    tailNode = uniform(tailScale),
    glowNode = uniform(glow)
  const paths = buildPaths('field', 'recorded', take).paths
  for (const path of paths) path.hit!.at = tick(path.hit!.at)
  const [stone, noise, plasma, hitFx] = await Promise.all([
    loadStone('frontier/', false),
    cast.noise3D('StarfallGrain'),
    bytes('StarfallJet.bin'),
    impacts(cast, paths),
    basins(cast, paths),
    mist(cast, paths),
  ])
  const jetMap = cast.hold(new T.DataTexture(plasma, 2048, 512, T.RGBAFormat))
  jetMap.wrapS = jetMap.wrapT = T.RepeatWrapping
  jetMap.magFilter = T.LinearFilter
  jetMap.minFilter = T.LinearMipmapLinearFilter
  jetMap.anisotropy = 4
  jetMap.generateMipmaps = true
  jetMap.needsUpdate = true
  const base = cast.hold(stone.base),
    bump = cast.hold(stone.relief)
  base.wrapS = base.wrapT = bump.wrapS = bump.wrapT = T.RepeatWrapping
  const grain = texture3D(noise),
    jet = texture(jetMap)
  const chips = debris(cast, grain, jet)
  const airGeometry = mantle(tailScale)
  // Extend only the aft end. The ray integrator uses the same local box.
  const extension = (11.8 - 1.6) * (tailScale - 1)
  const slip = new T.BoxGeometry(4.86, 4.86, 13.9 + extension).translate(0, 0, 4.85 + extension * 0.5)
  const flare = new T.BoxGeometry(8.72, 7.72, 8.72).translate(0, 1.51, 0)
  const geom = attribute('mantle', 'vec4')
  const windUV = vec4(geom.xyz, attribute('axialAge', 'float'))
  const inv = modelWorldMatrixInverse
  const cam = inv.mul(vec4(cameraPosition, 1)).xyz
  const dir = cameraPosition.sub(positionWorld).normalize()
  const localDir = inv.mul(vec4(dir, 0)).xyz.normalize()
  const closest = cast.eye.add(positionView.z)
  const relief = normalMap(texture(bump), vec2(0.68)).transformDirection(cameraWorldMatrix)
  const rgb = texture(base).rgb
  // StarfallAir uses an Always proxy: in the original take radiant gas is
  // visible across the contacted face, even when the bolide itself is hidden.
  // Retain the foreground depth around the caster and fade to the full gas
  // interval on the far side. Rock, mantle and shards keep normal depth tests.
  const hero = uniform(v3()),
    casterZ = cameraPosition.sub(hero).length()
  cast.layers.push(f => {
    hero.value.copy(f.hero)
  })
  const opticsPass = optics(cast),
    haze = gauze(cast)
  const lights = lighting(cast),
    lamp = v3(),
    ice = v3(0.19, 0.6, 1),
    wash = v3(0.29, 0.65, 1)
  for (const path of paths) {
    const index = path.number - 1,
      last = index === 14,
      seed = index * 0.357
    const { axis, radius: r, hit, start, duration } = path
    const target = hit!.point,
      ground = hit!.surface === 'ground'
    const end = hit!.at
    const bed = target.clone().setY(0)
    const face = orient(axis),
      frame = uniform(new T.Vector4()),
      roll = uniform(new T.Vector4()),
      axisNode = uniform(axis)
    const rock = cast.material(
      'Starfall | BolideV5',
      crust(rgb, normalWorld, relief, dir, positionGeometry, localDir, axisNode, frame, heatNode),
      'solid',
    )
    rock.map = base
    const body = cast.mesh(stone.geometry, rock)
    body.frustumCulled = true
    const mantleMat = cast.material(
      'Starfall | bow shock',
      wind(windUV, normalWorld, dir, closest.mul(5).saturate(), roll, glowNode, jet, sampler(jet)),
      'add',
    )
    mantleMat.positionNode = airSkin(geom, roll, tailNode, jet, sampler(jet)) as RGB
    const jetShell = cast.mesh(airGeometry, mantleMat, 47)
    jetShell.quaternion.copy(face)
    jetShell.frustumCulled = true
    const distance = cast.eye
      .mul(positionWorld.sub(cameraPosition).length())
      .div(positionView.z.negate().max(0.001))
    const far = distance.sub(casterZ).sub(1.45).div(6.5).saturate()
    function volume(impact: boolean) {
      const volumeRadius = impact ? r * plumeSize : r
      const span = distance.div(volumeRadius)
      const clock = uniform(new T.Vector4())
      const hit = uniform(new T.Vector4(tailScale, glow, +ground, 0))
      const sign = impact ? vec3(1, 1, -1) : vec3(-1, 1, 1)
      const wall = span.mul(far.mul(impact && last ? 0.155 : 1.56).add(1))
      const mat = cast.material(
        impact ? 'Starfall | blast plume' : 'Starfall | plasma',
        gas(
          cam.mul(sign),
          positionLocal.sub(cam).mul(sign),
          wall,
          screenCoordinate,
          clock,
          hit,
          grain,
          sampler(grain),
        ),
      )
      mat.side = T.BackSide
      mat.depthTest = false
      const mesh = cast.mesh(impact ? flare : slip, mat, 46)
      mesh.scale.setScalar(volumeRadius)
      mesh.frustumCulled = true
      if (impact) mesh.position.copy(target)
      else mesh.quaternion.copy(face)
      return { mesh, clock }
    }
    const tail = volume(false),
      plume = volume(true)
    const center = v3(),
      rollQuat = new T.Quaternion(),
      z = v3(0, 0, 1)
    cast.layers.push(({ t }) => {
      const since = t - end,
        active = t >= start && t < end
      const time = clamp((Math.min(t, end) - start) / duration) * duration
      body.visible = active
      jetShell.visible = t >= start && since < 0.48
      tail.mesh.visible = t >= start && since < 0.37
      plume.mesh.visible = since >= 0 && since < 1.68
      if (t < start || since > 1.74) return
      locate(path, Math.min(t, end), center)
      const appear = 0.015 + 0.985 * smooth(0, 0.19, time)
      if (active) {
        lights.add(
          lamp.copy(center).addScaledVector(axis, -1.37 * r),
          ice,
          appear * (12 + 21 * (time / duration) ** 2) * r * heat,
          6 * r + 3,
        )
        const spin = (index % 2 === 0 ? 1 : -1) * (88 + 13 * (index % 5))
        const angle = 308 + (index - 14) * 137.51 + (time - duration) * spin
        body.quaternion.copy(face).multiply(rollQuat.setFromAxisAngle(z, -angle * deg))
        body.position.copy(center)
        body.scale.setScalar(r * appear)
        frame.value.set(time, seed, appear, -1)
      }
      jetShell.position.copy(center)
      jetShell.scale.setScalar(r * appear)
      tail.mesh.position.copy(center)
      if (active) {
        roll.value.copy(frame.value)
        tail.clock.value.copy(frame.value)
      } else {
        roll.value.set(time + since * 0.29, seed, Math.exp(-6.1 * since), since)
        tail.clock.value.set(time + since * 0.48, seed, Math.exp(-10 * since), -2)
        plume.clock.value.set(since, seed, 1, +last)
        if (since < 1.35) {
          const power =
            (last ? 74 : 28) * Math.exp(-4.16 * since) +
            (ground ? (last ? 117 : 32) * Math.exp(-10.2 * since) : 0)
          lights.add(
            lamp.copy(target).addScaledVector(up, 0.7 * r),
            ice,
            power,
            6 * r + 3,
            ground ? 1 + since : 0,
          )
        }
        if (since < 1.25) chips.burst(target, r, since + 1 / 120, seed, ground, last)
        if (ground) chips.bed(bed, r * craterSize, since, seed)
      }
      if (since < 1.61) chips.trail(center, axis, face, r, time, duration, seed, Math.max(0, since))
    })
  }
  const end = paths[14].hit!
  cast.layers.push(f => {
    chips.flush()
    hitFx(f.t)
    const { RightHand, LeftHand } = f.bones
    if (RightHand && LeftHand) {
      lamp.lerpVectors(RightHand, LeftHand, 0.5).addScaledVector(f.forward, 0.11).addScaledVector(up, 0.28)
      lights.add(lamp, wash, 3.8 * clamp(f.t * 4) * clamp((1.64 - f.t) * 2), 5)
    }
    lights.shade(true)
    haze()
    const since = f.t - end.at
    const age = since < 0 ? since : since + 1 / 60
    opticsPass(f, end.point, 0, 0, 0, 1, 0, end.point, age, 20, 0.043, 0.45, 0.19, 0.27)
  })
}
