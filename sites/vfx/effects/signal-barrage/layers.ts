import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  normalWorld,
  positionWorld,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import { crater, reactor, strikeFront } from './feedback-nodes.ts'
import type { ScanMasks } from './index.ts'
import type { Host } from '../../stage/cast.ts'

export type RGB = readonly [number, number, number]
export const white: RGB = [0.88, 0.97, 1],
  cyan: RGB = [0.32, 0.78, 1],
  blue: RGB = [0.1, 0.4, 1],
  hot: RGB = [1, 0.6, 0.22],
  orange: RGB = [1, 0.3, 0.02],
  pure: RGB = [1, 1, 1]

interface Style {
  tex: keyof ScanMasks
  light: RGB
  dark?: RGB
  intensity: number
  curve?: [number, number, number, number] // ramp edges, power and alpha boost
  shape?: 'cube' | 'sphere'
  queue?: number
  capacity: number
}

const arcWhite: RGB = [0.86, 0.96, 1],
  arcBlue: RGB = [0.3, 0.72, 1],
  flame: RGB = [1, 0.93, 0.8],
  rust: RGB = [1, 0.42, 0.08]
const styles = {
  scar: { tex: 'GroundScar', light: pure, intensity: 1, queue: -60, capacity: 18 },
  plate: {
    tex: 'SquareSolid',
    light: [0.1, 0.11, 0.13],
    intensity: 1,
    queue: 2,
    shape: 'cube',
    capacity: 280,
  },
  wreck: { tex: 'Smoke', light: [0.1, 0.11, 0.13], intensity: 1, queue: 3, capacity: 96 },
  fire: { tex: 'NoiseCloud', light: flame, intensity: 1, capacity: 64 },
  arc: { tex: 'NoiseRidge', light: arcWhite, intensity: 1, capacity: 48 },
  shock: { tex: 'ShockRing', light: arcWhite, intensity: 1, capacity: 12 },
  warm: { tex: 'Glow', light: flame, intensity: 2.6, capacity: 20 },
  flare: {
    tex: 'Flare',
    light: flame,
    dark: rust,
    intensity: 4.5,
    curve: [0.05, 0.6, 1, 1],
    queue: 202,
    capacity: 12,
  },
  kill: {
    tex: 'Spark',
    light: flame,
    dark: rust,
    intensity: 6,
    curve: [0.25, 0.75, 1, 1],
    queue: 202,
    capacity: 32,
  },
  cross: {
    tex: 'Spark',
    light: arcWhite,
    dark: arcBlue,
    intensity: 5.5,
    curve: [0.25, 0.75, 1, 1],
    queue: 202,
    capacity: 64,
  },
  pop: { tex: 'Glow', light: arcWhite, intensity: 2.4, queue: 202, capacity: 24 },
  spark: {
    tex: 'Spark',
    light: arcWhite,
    dark: arcBlue,
    intensity: 2.6,
    curve: [0.2, 0.8, 1, 1],
    capacity: 740,
  },
  embers: { tex: 'Spark', light: flame, dark: rust, intensity: 4, curve: [0.2, 0.8, 1, 1], capacity: 600 },
  ripple: {
    tex: 'Ring',
    light: arcWhite,
    dark: arcBlue,
    intensity: 3,
    curve: [0.2, 0.9, 1, 1],
    capacity: 18,
  },
  front: { tex: 'Glow', light: pure, intensity: 1, capacity: 36 },
  streak: { tex: 'Glow', light: pure, intensity: 1, capacity: 520 },
  wash: { tex: 'Glow', light: pure, intensity: 1, queue: -55, capacity: 12 },
  shade: {
    tex: 'GlowSoft',
    light: [0.02, 0.05, 0.16],
    dark: [0.005, 0.012, 0.05],
    intensity: 1,
    queue: 0,
    capacity: 300,
  },
  body: {
    tex: 'SquareSolid',
    light: [0.03, 0.07, 0.2],
    dark: [0.01, 0.02, 0.07],
    intensity: 1,
    shape: 'cube',
    queue: 1,
    capacity: 160,
  },
  smoke: {
    tex: 'Smoke',
    light: [0.5, 0.66, 0.92],
    dark: [0.1, 0.17, 0.34],
    intensity: 1,
    curve: [0, 1, 1, 1.4],
    queue: 2,
    capacity: 96,
  },
  shell: {
    tex: 'NoiseCloud',
    light: blue,
    dark: [0.02, 0.1, 0.42],
    intensity: 1.1,
    curve: [0.3, 0.9, 1, 2],
    shape: 'sphere',
    queue: 3,
    capacity: 12,
  },
  round: {
    tex: 'Ring',
    light: white,
    dark: [0.2, 0.45, 1],
    intensity: 2.95,
    curve: [0.08, 0.71, 1, 1],
    capacity: 48,
  },
  face: {
    tex: 'InfoFace',
    light: white,
    dark: blue,
    intensity: 2.6,
    curve: [0.25, 0.95, 1.5, 1.2],
    shape: 'cube',
    capacity: 520,
  },
  bullet: {
    tex: 'InfoFace',
    light: [0.48, 0.84, 1],
    dark: blue,
    intensity: 1.78,
    curve: [0.35, 1, 1.8, 1.2],
    shape: 'cube',
    capacity: 160,
  },
  core: {
    tex: 'SquareSolid',
    light: pure,
    dark: cyan,
    intensity: 3.2,
    curve: [0.2, 0.9, 1, 1],
    shape: 'cube',
    capacity: 100,
  },
  bit: {
    tex: 'SquareSolid',
    light: white,
    dark: cyan,
    intensity: 3.2,
    curve: [0.2, 0.9, 1, 1],
    capacity: 900,
  },
  frame: {
    tex: 'Square',
    light: white,
    dark: [0.16, 0.35, 0.8],
    intensity: 2.48,
    curve: [0.2, 0.9, 1.6, 1.3],
    capacity: 100,
  },
  star: {
    tex: 'InfoStar',
    light: white,
    dark: cyan,
    intensity: 2.6,
    curve: [0.05, 0.6, 1, 1],
    capacity: 180,
  },
  hand: { tex: 'Glow', light: cyan, intensity: 1.5, capacity: 16 },
  glaze: { tex: 'Glow', light: blue, intensity: 1, capacity: 180 },
  glint: { tex: 'Glow', light: white, intensity: 2.2, capacity: 300 },
  prism: { tex: 'InfoEdge', light: pure, intensity: 3, shape: 'cube', capacity: 74 },
  flash: {
    tex: 'SquareSolid',
    light: white,
    dark: cyan,
    intensity: 2.8,
    curve: [0.3, 0.95, 1, 1],
    shape: 'cube',
    capacity: 42,
  },
  dot: { tex: 'Glow', light: hot, dark: orange, intensity: 0.6, queue: 199, capacity: 10 },
  ring: {
    tex: 'ScanRing',
    light: [1, 0.74, 0.44],
    dark: [1, 0.33, 0.09],
    intensity: 3.25,
    curve: [0.1, 0.84, 1, 1],
    queue: 200,
    capacity: 22,
  },
  corners: {
    tex: 'ScanBox',
    light: [1, 0.74, 0.44],
    dark: [1, 0.33, 0.09],
    intensity: 3.51,
    curve: [0.1, 0.84, 1, 1],
    queue: 200,
    capacity: 10,
  },
  blink: {
    tex: 'InfoStar',
    light: pure,
    dark: hot,
    intensity: 3.5,
    curve: [0.05, 0.6, 1, 1],
    queue: 201,
    capacity: 10,
  },
  blip: { tex: 'SquareSolid', light: hot, dark: orange, intensity: 3, queue: 200, capacity: 76 },
} satisfies Record<string, Style>

export type Kind = keyof typeof styles

const universal = wgslFn(`
fn scFx(value:f32, tint:vec4f, light:vec3f, dark:vec3f, curve:vec4f) -> vec4f {
    let v=pow(max(value,0.),curve.z);
    let rgb=mix(dark,light,smoothstep(curve.x,curve.y,v))*tint.rgb;
    let alpha=saturate(saturate(v*curve.w)*tint.a);
    return vec4f(rgb*alpha,alpha);
}
`)

// The flash cube loses blocks according to vertex alpha. The translucent
// outer shell uses the inverse Fresnel response and a different dissolve map.
const dissolve = wgslFn(`
fn scDissolve(mainTex:texture_2d<f32>, samp:sampler, noise:texture_2d<f32>, nr:sampler,
              st:vec2f, tint:vec4f, clock:f32, n:vec3f, p:vec3f, eye:vec3f, kind:f32) -> vec4f {
    let amount=saturate(1.-tint.a);
    let smoke=kind>1.5;
    let shell=kind>.5 && !smoke;
    var uv=st;
    var tiling=vec2f(1.5);
    var maskUV=st*tiling;
    var softness=.04;
    var bandWidth=.1;
    if (shell) {
        uv=st*vec2f(1.5,1.)+clock*vec2f(.1,-.2);
        softness=.06;
        maskUV=st*vec2f(2.,1.5);
        bandWidth=.06;
    } else if (smoke) {
        uv=.5*(st+floor(tint.xy));
        maskUV=uv*1.3+clock*vec2f(.05,.1);
        softness=.25;
    }
    let v=textureSample(mainTex,samp,uv).r;
    let d=textureSample(noise,nr,maskUV).r;
    let threshold=mix(-softness,1.+softness,amount);
    let keep=smoothstep(threshold-softness,threshold+softness,d);
    let band=keep*(1.-smoothstep(threshold+softness,threshold+softness+bandWidth,d))*step(.002,amount);
    let nv=abs(dot(normalize(n),normalize(eye-p)));
    var rgb=vec3f(0.);
    var alpha=keep;
    if(smoke) {
        let ramp=smoothstep(0.,1.,v);
        rgb=select(mix(vec3f(.1,.17,.34),vec3f(.5,.66,.92),ramp),
                   mix(vec3f(.02,.02,.03),vec3f(.1,.11,.13),ramp),kind>2.5);
        alpha*=saturate(v*1.4);
    } else if(shell) {
        let fresnel=pow(saturate(1.-nv),1.6);
        rgb=mix(vec3f(.02,.1,.42),vec3f(.1,.4,1.),smoothstep(.3,.9,v));
        rgb=(rgb+vec3f(.48,1.17,1.5)*band)*tint.rgb+vec3f(.05,.2,.5)*fresnel;
        alpha*=saturate(v*2.)*fresnel;
    } else {
        let fresnel=pow(saturate(nv),1.6);
        rgb=mix(vec3f(.32,.78,1.),vec3f(.88,.97,1.),smoothstep(.3,.95,v));
        rgb=(rgb+vec3f(1.76,1.94,2.)*band)*tint.rgb;
        alpha*=saturate(v)*mix(1.,fresnel,.75);
    }
    return vec4f(rgb*alpha,alpha);
}
`)

const wash = wgslFn(`
fn scWash(uv:vec2f, tint:vec4f) -> vec4f {
    let p=uv*2.-vec2f(1.);
    let r=length(p);
    let t=-.72*tint.x;
    let drift=vec2f(.13,-.21)*t;
    let n=scGrain(p*4.6+drift)*.66+scGrain(p*12.5-drift)*.34-.5;
    let phi=atan2(p.y,p.x+.00001);
    let phase=phi*4.+r*.2+t;
    let lobe=.5+.5*cos(phase+n*1.4);
    let d=r*(1.13-.23*lobe)+.04*abs(sin(phase*1.5))-n*.24;
    let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
    let pool=1.-smoothstep(.34,.75,d);
    let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
    let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
    let haze=max(0.,mix(r,d,.27));
    let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
    let alpha=falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n)*tint.a;
    let rgb=mix(vec3f(.006,.014,.084),vec3f(.015,.108,.24),saturate(.24+.21*lip+.12*vein+.13*n));
    return vec4f(rgb*alpha,alpha);
}
fn scInkHash(p:vec2f) -> f32 {
    var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
    a+=vec3f(dot(a,a.yzx+vec3f(19.19)));
    return fract((a.x+a.y)*a.z);
}
fn scGrain(p:vec2f) -> f32 {
    let i=floor(p);
    let x=fract(p);
    let f=x*x*(vec2f(3.)-2.*x);
    return mix(mix(scInkHash(i),scInkHash(i+vec2f(1.,0.)),f.x),
               mix(scInkHash(i+vec2f(0.,1.)),scInkHash(i+vec2f(1.)),f.x),f.y);
}
`)

const matrix = new T.Matrix4()
const sizes = new T.Vector3()

// Additive variants with identical masks, blend state and geometry share a
// draw. Their ramps travel with the particles, even during reflected passes.
const shared: Partial<Record<Kind, Kind>> = {
  hand: 'glaze',
  glint: 'glaze',
  warm: 'glaze',
  ripple: 'round',
  cross: 'kill',
  embers: 'spark',
  bullet: 'face',
  streak: 'front',
}
const defaultRamp: [number, number, number, number] = [0, 1, 1, 1]
interface Output {
  add(
    p: T.Vector3,
    q: T.Quaternion,
    size: number,
    alpha: number,
    gain?: number,
    c?: RGB,
    height?: number,
    depth?: number,
  ): void
}
class Batch {
  private mesh: T.InstancedMesh
  private tint: T.InstancedBufferAttribute
  private material: T.NodeMaterial
  private attrs: T.InstancedBufferAttribute[] = []
  private light?: T.InstancedBufferAttribute
  private dark?: T.InstancedBufferAttribute
  private ramp?: T.InstancedBufferAttribute
  private profile?: T.InstancedBufferAttribute
  constructor(root: T.Group, key: Kind, masks: ScanMasks, clock: T.Node<'float'>, capacity: number) {
    const s: Style = styles[key]
    const geo =
      s.shape === 'cube'
        ? new T.BoxGeometry(1, 1, 1)
        : s.shape === 'sphere'
          ? new T.SphereGeometry(0.5, 24, 14)
          : new T.PlaneGeometry(1, 1)
    const stream = (name: string, n: number) => {
      const values = new T.InstancedBufferAttribute(new Float32Array(capacity * n), n)
      values.setUsage(T.DynamicDrawUsage)
      geo.setAttribute(name, values)
      this.attrs.push(values)
      return values
    }
    this.tint = stream('scTint', 4)

    const m = (this.material = new T.NodeMaterial())
    const order = s.queue ?? 100
    m.name = 'Scan • ' + key
    m.transparent = true
    m.depthWrite = false
    m.depthTest = order < 199
    m.blending = T.CustomBlending
    m.blendSrc = T.OneFactor
    m.blendDst = order < 100 ? T.OneMinusSrcAlphaFactor : T.OneFactor
    m.blendSrcAlpha = T.ZeroFactor
    m.blendDstAlpha = T.OneFactor
    m.side = key === 'shell' ? T.FrontSide : T.DoubleSide
    m.fog = false
    m.forceSinglePass = true
    const tex = texture(masks[s.tex]),
      rgba = attribute('scTint', 'vec4')
    if (key === 'wash') m.fragmentNode = wash(uv(), rgba)
    else if (key === 'scar') m.fragmentNode = crater(tex, tex, uv(), rgba, clock)
    else if (key === 'front') {
      this.profile = stream('scProfile', 1)
      m.fragmentNode = strikeFront(uv(), rgba, attribute('scProfile', 'float'))
    } else if (key === 'fire' || key === 'arc' || key === 'shock') {
      const mask = texture(masks.GlowSoft)
      const map = texture(key === 'fire' ? masks.NoiseCell : masks.NoiseCloud)
      m.fragmentNode = reactor(
        tex,
        tex,
        map,
        map,
        mask,
        mask,
        uv(),
        rgba,
        clock,
        key === 'shock' ? 2 : key === 'arc' ? 1 : 0,
      )
    } else if (key === 'flash' || key === 'shell' || key === 'smoke' || key === 'wreck') {
      const kind = key === 'wreck' ? 3 : key === 'smoke' ? 2 : key === 'shell' ? 1 : 0
      const map = texture(kind >= 2 ? masks.NoiseCloud : masks.Digital)
      m.fragmentNode = dissolve(
        tex,
        tex,
        map,
        map,
        uv(),
        rgba,
        clock,
        normalWorld,
        positionWorld,
        cameraPosition,
        kind,
      )
    } else if (capacity > s.capacity) {
      this.light = stream('scLight', 3)
      this.dark = stream('scDark', 3)
      this.ramp = stream('scRamp', 4)
      m.fragmentNode = universal(
        tex.r,
        rgba,
        attribute('scLight', 'vec3'),
        attribute('scDark', 'vec3'),
        attribute('scRamp', 'vec4'),
      )
    } else {
      const ramp = s.curve ?? defaultRamp
      const dark = s.dark ?? s.light
      m.fragmentNode = universal(tex.r, rgba, vec3(...s.light), vec3(...dark), vec4(...ramp))
    }
    const mesh = (this.mesh = new T.InstancedMesh(geo, m, capacity))
    mesh.name = 'Scan | ' + key
    mesh.frustumCulled = false
    mesh.renderOrder = order
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.count = 0
    root.add(mesh)
  }
  clear() {
    this.mesh.count = 0
  }
  output(key: Kind): Output {
    const s: Style = styles[key],
      dark = s.dark ?? s.light,
      curve = s.curve ?? defaultRamp
    return {
      add: (p, q, size, alpha, gain = 1, c = pure, height = size, depth = size) => {
        const i = this.mesh.count
        if (alpha <= 0.001 || size <= 0.00001 || i >= this.tint.count) return
        const value = gain * s.intensity
        this.mesh.setMatrixAt(i, matrix.compose(p, q, sizes.set(size, height, depth)))
        this.tint.setXYZW(i, c[0] * value, c[1] * value, c[2] * value, alpha)
        this.light?.setXYZ(i, ...s.light)
        this.dark?.setXYZ(i, ...dark)
        this.ramp?.setXYZW(i, ...curve)
        this.profile?.setX(i, key === 'streak' ? 1 : 0)
        this.mesh.count++
      },
    }
  }
  commit() {
    const n = this.mesh.count
    this.mesh.visible = n > 0
    if (!n) return
    const transforms = this.mesh.instanceMatrix
    transforms.clearUpdateRanges()
    transforms.addUpdateRange(0, n * 16)
    transforms.needsUpdate = true
    for (const a of this.attrs) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, n * a.itemSize)
      a.needsUpdate = true
    }
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}

export class Layers {
  readonly batch = {} as Record<Kind, Output>
  readonly clock = uniform(0)
  private batches: Batch[] = []
  private offset: number
  constructor(h: Host, masks: ScanMasks) {
    this.offset = h.samples[0]?.marks.game?.x ?? 1.25
    const groups = new Map<Kind, Kind[]>()
    for (const key of Object.keys(styles) as Kind[]) {
      const group = shared[key] ?? key
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group)!.push(key)
    }
    for (const [group, keys] of groups) {
      const capacity = keys.reduce((n, k) => n + styles[k].capacity, 0)
      const batch = new Batch(h.root, group, masks, this.clock, capacity)
      for (const key of keys) this.batch[key] = batch.output(key)
      this.batches.push(batch)
    }
  }
  begin(t: number) {
    this.clock.value = t + this.offset
    for (const b of this.batches) b.clear()
  }
  commit() {
    for (const b of this.batches) b.commit()
  }
  dispose() {
    for (const b of this.batches) b.dispose()
  }
}
