import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  cameraWorldMatrix,
  float,
  normalMap,
  normalWorld,
  positionGeometry,
  positionWorld,
  texture,
  uniform,
  uv,
  vec3,
  wgslFn,
} from 'three/tsl'
import { metal, type Uniforms } from './materials.ts'
import { ease } from './vfx/strips.ts'

import type { Cast, Pack } from './live/assets.ts'
import { frameAt, type Cut } from './live/motion.ts'

export async function loadHeroMask() {
  const map = await new T.TextureLoader().loadAsync('fx/hero/T_Hero_Mask.png')
  map.name = 'T_Hero_Mask'
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.minFilter = T.LinearMipmapNearestFilter
  return map
}

// M_Hero uses URP Lit's metallic workflow. R and A contain metallic and
// smoothness. The original unlit Hero_RuneGlow pass uses two linear masks.
const armorLight = wgslFn<T.Node[]>(`
fn nyxLit(dye:vec3f,mask:vec2f,lit:f32,rune:f32,n:vec3f,view:vec3f,local:vec3f,clock:f32,
  p:vec3f,charge:f32,glint:vec3f,lamps:mat4x4f,tints:mat4x4f) -> vec3f {
  let v=normalize(view);
  let l=vec3f(.089136,.235573,-.96776);
  let sun=vec3f(1.885,2.375,2.8);
  let metal=mask.x;
  let polish=.9*mask.y;
  let rough=max(.0078125,(1.-polish)*(1.-polish));
  let r2=rough*rough;
  let oneMinus=.96*(1.-metal);
  let diff=dye*oneMinus;
  let spec=mix(vec3f(.04),dye,metal);
  let direct=nyxBRDF(n,l,v,diff,spec*1.22,rough)*sun;
  let nv=saturate(dot(v,n));
  let grazing=saturate(polish+1.-oneMinus);
  let fres=pow(1.-nv,4.);
  // Linear SC_Main trilight colours. Approximate the diffuse probe and the
  // glossy sky reflection independently, so they follow the skinned normals.
  let sky=vec3f(.477,.621,.787);
  let equator=vec3f(.319,.406,.507);
  let ground=vec3f(.068,.084,.100);
  let upper=mix(equator,sky,.094);
  let ambient=mix(equator,select(ground,upper,n.y>0.),abs(n.y)*.953);
  let reflected=reflect(-v,n);
  let env=mix(vec3f(.043,.057,.073),vec3f(.168,.247,.327),saturate(reflected.y*.63+.47));
  let rimGain=1.+vec3f(.98,.71,.45)*sqrt(fres);
  let bounce=env*mix(spec,vec3f(grazing),fres)*rimGain/(1.+r2);
  let pulse=.75+.25*sin(dot(local,vec3f(1.,1.,-1.))*22.-clock*3.1416);
  let gold=vec3f(1.6,.832,.256);
  // Keep the thin steady strips bright after the stage's FXAA and grade.
  let glow=gold*(rune*.12*pulse*vec3f(1.08,1.38,2.16)+lit*3.*vec3f(1.16,1.54,2.43));
  // Skills with their own armour-light pass leave charge at zero. The
  // remaining skills supply up to four world-space lamp records.
  var aura=glint;
  if(charge>0.){
    var extra=vec3f(0.);
    var found=false;
    for(var i=0u;i<4u;i++){
      if(lamps[i].w<=0.){continue;}
      found=true;
      let delta=lamps[i].xyz-p;
      let distSq=max(.01,dot(delta,delta));
      let scaled=distSq*lamps[i].w;
      let fall=saturate(1.-scaled*scaled);
      let dir=delta*inverseSqrt(distSq);
      extra+=nyxBRDF(n,dir,v,diff,spec,rough)*tints[i].rgb*(fall*fall/distSq);
    }
    if(found){aura=min(vec3f(18.),extra*vec3f(.97,.89,.79));}
  }
  // The linear gains compensate the shared arena grade before tonemapping.
  let indirect=diff*(ambient*vec3f(.967,1.041,1.008)+.214*(dye-.18));
  let fill=vec3f(.0002,.00034,.00114);
  return indirect+direct*vec3f(.904,.842,.799)+bounce+glow+aura+fill;
}
fn nyxBRDF(n:vec3f,l:vec3f,v:vec3f,diff:vec3f,spec:vec3f,rough:f32) -> vec3f {
  let h=(v+l)*inverseSqrt(max(1e-7,dot(v+l,v+l)));
  let r2=rough*rough;
  let nh=saturate(dot(n,h));
  let lh=saturate(dot(l,h));
  let d=nh*nh*(r2-1.)+1.00001;
  let ggx=r2/(d*d*max(.1,lh*lh)*(4.*rough+2.));
  return (diff+spec*ggx)*saturate(dot(l,n));
}`)

const bladeLight = wgslFn<T.Node[]>(`
fn edgeLight(paint:vec4f,n:vec3f,v:vec3f,u:f32,clock:f32,charge:f32,tint:vec3f) -> vec3f {
  let fres=pow(1.-saturate(dot(n,normalize(v))),3.);
  let gleam=pow(saturate(dot(normalize(vec3f(.1,.45,-1.)+normalize(v)),n)),54.);
  let pulse=.76+.24*sin(u*22.-clock*9.);
  let base=mix(vec3f(.028,.025,.044),vec3f(.18,.19,.28),paint.a);
  let glow=pow(paint.r,2.)*vec3f(.84,.82,2.85)+vec3f(.68,.51,2.34)*(paint.g+paint.b)*pulse;
  return base*(.55+n.y*.43)+vec3f(.62,.72,.94)*gleam+vec3f(.10,.08,.32)*fres
      +tint*(glow+vec3f(.43,.64,1.26)*charge*paint.a*pulse);
}`)

export function actor(scene: T.Scene, pack: Pack<Cast>, state: Uniforms) {
  const { meta: m, floats, geometry, maps } = pack
  const skin = geometry(m.body)
  skin.setAttribute('skinWeight', new T.BufferAttribute(floats(m.weights), 4))
  skin.setAttribute('skinIndex', new T.BufferAttribute(new Uint16Array(pack.data, ...m.joints), 4))
  const gear = new T.MeshBasicNodeMaterial()
  for (const map of [maps.T_Hero_Emission, maps.T_Hero_BackRune]) {
    if (map.colorSpace !== T.NoColorSpace) {
      map.colorSpace = T.NoColorSpace
      map.needsUpdate = true
    }
  }
  const base = texture(maps.T_Hero_BaseColor),
    lights = texture(maps.T_Hero_Emission),
    runic = texture(maps.T_Hero_BackRune)
  // A small mip bias compensates for the pack's reduced map resolution.
  const normals = texture(maps.T_Hero_Normal)
  const n = normalMap(normals.bias(float(-0.33))).transformDirection(cameraWorldMatrix)
  const view = cameraPosition.sub(positionWorld)
  const d = state.target.sub(positionWorld)
  const rim = n
    .dot(d.div(d.dot(d).max(0.00001).sqrt()))
    .mul(0.5)
    .add(0.5)
    .pow(2)
  const glint = state.lightColor
    .mul(vec3(0.21, 0.37, 0.81))
    .mul(state.charge)
    .mul(rim)
    .div(d.dot(d).mul(0.11).add(1))
  const metalColor = (
    maps.T_Hero_Mask
      ? armorLight(
          base.bias(float(-0.48)).rgb,
          texture(maps.T_Hero_Mask).ra,
          lights.bias(float(-0.56)).r,
          runic.bias(float(-0.31)).r,
          n,
          view,
          positionGeometry,
          state.time,
          positionWorld,
          state.charge,
          glint,
          state.lamps,
          state.colors,
        )
      : (metal(base.rgb, lights.rgb, runic.rgb, n, view, state.time, state.charge) as T.Node<'vec3'>).add(
          glint,
        )
  ) as T.Node<'vec3'>
  gear.name = 'Nyx'
  gear.map = maps.T_Hero_BaseColor
  gear.colorNode = metalColor
  const body = new T.SkinnedMesh(skin, gear)
  body.name = 'Nyx'
  body.frustumCulled = false
  const pivot = new T.Group()
  scene.add(body, pivot)

  const poses = floats(m.pose),
    hover = floats(m.hover),
    bind = floats(m.bind)
  const count = m.bones.length,
    span = count + 2
  const inverses: T.Matrix4[] = []
  const bones = m.bones.map((name, i) => {
    const node = new T.Bone()
    node.name = name
    pivot.add(node)
    inverses.push(new T.Matrix4().fromArray(bind, 16 * i))
    return node
  })
  body.bindMode = T.DetachedBindMode
  body.bind(new T.Skeleton(bones, inverses), new T.Matrix4())
  const weapon = new T.MeshBasicNodeMaterial()
  const visibility = uniform(1)
  weapon.name = 'Forged edge'
  const paint = attribute('paint', 'vec4')
  const detail = bladeLight(
    paint,
    normalWorld,
    view,
    uv().x,
    state.time,
    state.charge,
    state.lightColor,
  ) as T.Node<'vec3'>
  const threshold = uv()
    .x.mul(0.83)
    .add(uv().y.mul(37).add(uv().x.mul(89)).sin().mul(0.08))
    .add(0.088)
  const edge = threshold.sub(visibility).abs().mul(-29).exp2().mul(visibility.lessThan(0.995).select(1, 0))
  weapon.maskNode = threshold.lessThanEqual(visibility)
  weapon.colorNode = detail.add(vec3(0.98, 1.65, 3.5).mul(edge))
  const katana = new T.Mesh(geometry(m.katana), weapon)
  const saya = new T.Mesh(geometry(m.saya), weapon)
  pivot.add(katana, saya)
  const nodes = [...bones, katana, saya]
  const hand = bones[m.bones.indexOf('RightHand')]
  const tip = new T.Vector3(),
    grip = new T.Vector3(),
    palm = new T.Vector3()
  const v = new T.Vector3(),
    tmp = new T.Vector3(),
    rot = new T.Quaternion()
  const localTip = new T.Vector3().fromArray(m.tip)
  const center = new T.Vector3(),
    outward = new T.Vector3(),
    tangent = new T.Vector3(),
    normal = new T.Vector3()
  const before = new T.Vector3(),
    after = new T.Vector3()
  const up = T.Object3D.DEFAULT_UP
  // The offset at the point of contact is sampled from the original clip,
  // then rotated and translated into the player's current frame.
  function bladeAt(k: number, target: T.Vector3) {
    const i = (k * span + count) * 10
    v.fromArray(poses, i)
    rot.fromArray(poses, i + 3)
    target
      .copy(localTip)
      .multiply(tmp.fromArray(poses, i + 7))
      .applyQuaternion(rot)
      .add(v)
  }
  function cut(event: Cut, origin: T.Vector3, yaw: number, seed: number) {
    const step = event.step,
      clip = m.clips[step]
    const i = m.time.indexOf(clip.strikes[event.index], clip.start)
    center.fromArray(poses, i * span * 10)
    center.y += 0.42
    bladeAt(i, outward)
    bladeAt(Math.max(i - 4, clip.start), before)
    bladeAt(Math.min(i + 4, clip.end), after)
    outward.sub(center)
    before.sub(center)
    after.sub(center)
    normal.crossVectors(before, outward).add(v.crossVectors(outward, after)).normalize()
    tangent.crossVectors(normal, outward).normalize()
    outward.addScaledVector(normal, -outward.dot(normal)).normalize()
    if (step === 1 || step === 2) {
      outward.y = step === 1 ? -0.49 : 0.48
      outward.normalize()
    }
    if (step === 4) {
      outward.set(0, 0.327, -1).normalize()
      tangent.set(-1, 0.175, 0).normalize()
    }
    if (step === 5) {
      outward.set(0, 0.31, -1).normalize()
      tangent.set(1, 0.38, 0.06).normalize()
    }
    center.applyAxisAngle(up, yaw).add(origin)
    tangent.applyAxisAngle(up, yaw)
    outward.applyAxisAngle(up, yaw)
    return {
      center,
      outward,
      tangent,
      radius: step === 5 ? 2.87 : step === 4 ? 2.07 : 1.97,
      angle: step === 4 ? Math.PI * 1.92 : step === 5 ? 3.7 : 2.91,
      seed,
      kind: step === 4 ? 'spin' : step === 5 ? 'finish' : 'slash',
    }
  }
  function read(node: T.Object3D, data: Float32Array, i: number, j: number, t: number) {
    node.position.fromArray(data, i).lerp(tmp.fromArray(data, j), t)
    node.quaternion.fromArray(data, i + 3).slerp(rot.fromArray(data, j + 3), t)
    node.scale.fromArray(data, i + 7).lerp(tmp.fromArray(data, j + 7), t)
  }
  function pose(
    t: number,
    sword: boolean,
    step: number,
    local: number,
    origin: T.Vector3,
    yaw: number,
    entered: number,
  ) {
    pivot.position.copy(origin)
    pivot.rotation.y = yaw + (sword ? 0 : m.flightYaw)
    katana.visible = saya.visible = sword
    visibility.value = ease((t - entered) / 0.315)
    if (sword) {
      const clip = m.clips[step]
      const { a, b, ratio } = frameAt(clip, m.time, step ? local : Math.abs(Math.sin(t * 1.37)) * 0.64)
      const start = step === 1 ? 1 - ease(local / 0.058) : 0
      const rest = step > 0 ? Math.max(start, ease((local - m.time[clip.end] + 0.044) / 0.072)) : 0
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        read(node, poses, (a * span + i) * 10, (b * span + i) * 10, ratio)
        if (rest) {
          node.position.lerp(tmp.fromArray(poses, i * 10), rest)
          node.quaternion.slerp(rot.fromArray(poses, i * 10 + 3), rest)
        }
      }
    } else {
      const position = (0.5 - 0.5 * Math.cos(t * 1.14)) * (hover.length / (count * 10) - 1)
      const a = Math.floor(position),
        b = Math.ceil(position)
      for (let i = 0; i < count; i++)
        read(bones[i], hover, (a * count + i) * 10, (b * count + i) * 10, position - a)
    }
    pivot.updateMatrixWorld(true)
    palm.setFromMatrixPosition(hand.matrixWorld)
    grip.setFromMatrixPosition(katana.matrixWorld)
    tip.copy(localTip).applyMatrix4(katana.matrixWorld)
  }
  return { pose, cut, tip, grip, palm, body, pivot }
}
