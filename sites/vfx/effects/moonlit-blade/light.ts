import * as T from 'three/webgpu'
import { cameraPosition, normalWorld, positionWorld, texture, uniform, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { surface, V3, sat } from './stream.ts'

const bounce = wgslFn(/* wgsl */ `
fn swordLight(p:vec3f,n:vec3f,eye:vec3f,base:vec3f,lights:mat4x4f,color:mat4x4f,white:f32)->vec4f {
  if(white>.5){return vec4f(5.,5.,5.,1.);}
  var sum=vec3f(0.);
  let v=normalize(eye-p);
  for(var j=0u;j<2u;j++){
    let delta=lights[j].xyz-p;
    let dist=max(dot(delta,delta),.019);
    let l=normalize(delta);
    let fall=saturate(1.-dist*lights[j].w);
    let h=normalize(l+v);
    let spec=pow(saturate(dot(n,h)),67.);
    let diffuse=base*.72+vec3f(.014);
    let hot=(diffuse+vec3f(.32*spec))*saturate(dot(l,n));
    sum+=color[j].rgb*hot*fall*fall/dist;
  }
  return vec4f(sum,0.);
}
`)

// The shared armor uses a bespoke material. Add the two short-range lights
// on a second pass over the same skeleton, and reuse it for the white ink mask.
const activeLamps = new WeakMap<object, object>()
export function lighting(h: Host) {
  const original = h.scene.getObjectByName('Nyx')
  const m = surface('Guard light')
  m.side = T.FrontSide
  const white = uniform(0)
  const { lamps, colors } = h.state
  const power = uniform(new T.Matrix4())
  let overlay: T.SkinnedMesh | undefined
  if (original instanceof T.SkinnedMesh && original.material.map) {
    m.fragmentNode = bounce(
      positionWorld,
      normalWorld,
      cameraPosition,
      texture(original.material.map).rgb,
      lamps,
      power,
      white,
    )
    overlay = new T.SkinnedMesh(original.geometry, m)
    overlay.name = m.name
    overlay.frustumCulled = false
    overlay.bindMode = T.DetachedBindMode
    overlay.bind(original.skeleton, original.bindMatrix)
    overlay.matrixAutoUpdate = false
    overlay.matrix.copy(original.matrixWorld)
    h.root.add(overlay)
  }
  const start = h.samples.find(s => s.marks.blade?.x < 0.5)?.t ?? 0.22
  const star = h.samples.findIndex(s => s.marks.ult.y === 3)
  const ring = h.samples.find(s => s.marks.ult.y === 7)
  const p = new V3()
  const violet = new T.Color().setRGB(0.44, 0.38, 1, T.SRGBColorSpace)
  const rose = new T.Color().setRGB(1, 0.72, 0.96, T.SRGBColorSpace)
  const magenta = new T.Color().setRGB(0.74, 0.24, 1, T.SRGBColorSpace)
  function emit(i: number, at: T.Vector3, radius: number, color: T.Color, strength: number) {
    const k = 4 * i
    at.toArray(lamps.value.elements, k)
    lamps.value.elements[k + 3] = 1 / (radius * radius)
    const rgb = colors.value.elements
    for (let j = 0; j < 3; j++) {
      const v = (j === 0 ? color.r : j === 1 ? color.g : color.b) * strength
      power.value.elements[k + j] = v * (i === 0 ? 0.72 : 0.49)
      rgb[k + j] = v * 0.021
    }
  }
  function draw(f: Frame) {
    activeLamps.set(lamps, power)
    const mark = f.marks,
      t = f.t
    let lit = false
    white.value = mark.shade.y
    for (let i = 0; i < 8; i++)
      power.value.elements[i] = colors.value.elements[i] = lamps.value.elements[i] = 0
    if (mark.blade && mark.blade.x < 0.5) {
      const u = ((t - start) / 0.6) % 1
      emit(
        0,
        p.copy(mark.katana).addScaledVector(mark.katanaF, 0.4),
        5,
        violet,
        2.2 * (1 - 0.2 * Math.abs(u * 2 - 1)),
      )
      lit = true
    }
    if (t < 0.35) {
      emit(1, f.bones.RightHand, 7, violet, 9 * 0.55 * sat(1 - t / 0.35))
      lit = true
    } else if (star > 0 && t >= h.samples[star].t && t < h.samples[star].t + 0.35) {
      emit(1, h.samples[star - 1].marks.katana, 8, rose, 16 * 0.18 * sat(1 - (t - h.samples[star].t) / 0.35))
      lit = true
    } else if (ring && t >= ring.t && t < ring.t + 0.8) {
      const u = (t - ring.t) / 0.8
      emit(1, ring.marks.chest, 10, magenta, 9 * 0.55 * (u < 0.4 ? 1 - 0.75 * u : (0.7 * (1 - u)) / 0.6))
      lit = true
    }
    if (overlay) {
      overlay.visible = !!white.value || lit
      overlay.renderOrder = white.value ? 150 : 12
    }
  }
  function dispose() {
    if (activeLamps.get(lamps) === power) {
      lamps.value.elements.fill(0, 0, 8)
      colors.value.elements.fill(0, 0, 8)
      activeLamps.delete(lamps)
    }
    overlay?.removeFromParent()
    m.dispose()
  }
  return { draw, dispose }
}
