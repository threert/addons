import * as T from 'three/webgpu'
import {
  cameraFar,
  cameraNear,
  perspectiveDepthToViewZ,
  positionGeometry,
  sampler,
  screenUV,
  uniform,
  vec4,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import { hitLife, hitRadius } from './strike.ts'
import type { Frame } from '../../stage/cast.ts'
import type { Stage } from './stage.ts'
import type { V } from './math.ts'
import {
  add,
  burst,
  draw,
  drop,
  full,
  gather,
  land,
  max,
  min,
  rad,
  release,
  sat,
  smooth,
  up,
} from './math.ts'

// Post_RadialBlur's lens, travelling pressure wave, chromatic pulse and negative impact wash.
// The sole input is this camera's live HDR framebuffer, before the shared bloom and grade.
const lensShader = `
fn bloomOptics(uv: vec2f, buf: texture_2d<f32>, smp: sampler, lens: vec4f, wave: vec4f, blur: vec4f,
               ctl: vec4f, ink: vec4f, depth: f32, nearLimit: f32, front: vec4f, air: vec4f, actor: vec4f) -> vec4f {
  let aspect = vec2f(ctl.x, 1.);
  var src = uv;
  let cover = smoothstep(nearLimit * .82, nearLimit * .95, depth);
  if (lens.w * cover > 0.) {
    let delta = (uv - lens.xy) * aspect;
    let r = length(delta) + 1e-5;
    let radius = lens.z;
    let fall = saturate(1. - r / (radius * 8.));
    let k = min(cover * lens.w * radius * radius / (r * r + radius * radius) * fall * fall, .985);
    var twist = cover * ctl.z * min(radius / r, 1.6) * fall * fall;
    twist += sin(ctl.w * 2.6 - r / radius * 5.) * .09 * min(radius / r, 1.) * fall * saturate(ctl.z * 4.);
    let p = delta * (1. - k);
    let sn = sin(twist); let cs = cos(twist);
    src = lens.xy + vec2f(p.x * cs - p.y * sn, p.x * sn + p.y * cs) / aspect;
  }
  var kick = vec2f(0.);
  var deflect = vec2f(0.);
  if (front.w > 0.) {
    let v = (uv-front.xy)*aspect / max(.002, front.z);
    let r = max(length(v), .00001);
    if (r < 1.) {
      let n = v/r;
      let phase = air.y;
      let swirl = sin(6.4*v.x + 3.6*v.y + phase*1.3)*cos(5.8*v.y - 2.2*v.x + phase*.87);
      let pulse = r - air.z + .082*swirl;
      let compress = exp2(-36.*pulse*pulse) - .72*exp2(-52.*(pulse-.225)*(pulse-.225));
      let heat = .38*sin(17.*v.y + phase*1.84 + swirl*2.) + .62*swirl;
      let gate = smoothstep(.083,air.z*.71,r)*(1.-smoothstep(.78,1.,r));
      let visible = smoothstep(air.x-.54,air.x+.23,depth);
      deflect += (n*(compress+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*visible*front.w;
    }
  }
  if (wave.w > 0.) {
    let d = (uv - wave.xy) * aspect;
    let r = length(d) + 1e-5;
    let x = (r - wave.z) / max(ctl.y, .0001);
    kick = -d / r * (x * exp(-x * x) * 2.33 * wave.w);
    if (wave.w > .004 && wave.z > .02) {
      let ratio = r/wave.z;
      if (ratio < 1.1 && ratio > .21) {
        let n = d/r;
        let phase = 17.*ctl.w;
        let curl = sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
        let edge = (ratio-.78+.057*curl)*6.;
        let fade = smoothstep(.004,.039,wave.w)*smoothstep(.026,.135,wave.z);
        deflect += (n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
      }
    }
  }
  if (front.w + wave.w > 0.) {
    let inset = min(uv,1.-uv)*aspect;
    let edge = smoothstep(.001,.036,min(inset.x,inset.y));
    let drag = deflect * edge * inverseSqrt(1.+dot(deflect,deflect)*2150.);
    var cover = 1.;
    if (actor.z > 0.) {
      let scale = vec2f(1.,.49)/max(.005,actor.z);
      let toActor = (uv-actor.xy)*aspect*scale;
      cover = smoothstep(.61,1.26,min(length(toActor),length(toActor+drag*scale)));
    }
    src += (kick+drag*cover)/aspect;
  }
  var c: vec3f;
  if (blur.z < 1e-5) {
    c = textureSampleLevel(buf, smp, src, 0.).rgb;
  } else {
    let delta = src - blur.xy;
    let s = blur.z * saturate(length(delta) / .4);
    let px = uv * vec2f(textureDimensions(buf));
    let grain = fract(52.9829189 * fract(dot(px,vec2f(.06711056,.00583715))));
    let base = delta * (s * (-.2 + grain * .1));
    let spread = delta * (s * .12);
    let fringe = (src - .5) * (s * .05);
    for (var channel = 0; channel < 3; channel++) {
      let p = src + fringe * f32(channel) + base;
      c[channel] = mix(textureSampleLevel(buf,smp,p,0.)[channel], textureSampleLevel(buf,smp,p+spread,0.)[channel], .75);
    }
  }
  if (ink.x > .001) {
    let p = src * aspect;
    let n = bloomInkNoise(p * 90.) * .6 + bloomInkNoise(p * 23. + 7.3) * .4;
    let blot = bloomInkNoise(p * 6. + 3.1);
    let lum = dot(c, vec3f(.299, .587, .114));
    let thr = ink.z; let rough = ink.w;
    let x = lum + (n - .5) * thr * rough;
    let solid = smoothstep(thr * .92, thr * 1.08, x);
    let falloff = min(thr,1.57);
    let wash = smoothstep(falloff * .22, falloff * .8, lum + (blot - .5) * falloff * rough * 1.6) * (.3 + .25 * n);
    let paper = mix(vec3f(.004, .004, .012), vec3f(1.87, 1.85, 2.03), max(solid, wash * .55 * (1. - solid)));
    c = mix(c, paper, ink.x);
  }
  return vec4f(mix(c, vec3f(1.25, 1.22, 1.3), ink.y), 1.);
}
fn bloomInkHash(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1,311.7))) * 43758.5453);
}
fn bloomInkNoise(p: vec2f) -> f32 {
  let i = floor(p); var f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(bloomInkHash(i), bloomInkHash(i + vec2f(1.,0.)), f.x),
             mix(bloomInkHash(i + vec2f(0.,1.)), bloomInkHash(i + vec2f(1.,1.)), f.x), f.y);
}
`

export class Optics {
  private readonly image = new T.FramebufferTexture(1, 1)
  private readonly source = viewportTexture(screenUV, null, this.image)
  private readonly depthImage = new T.DepthTexture(1, 1)
  private readonly depth = new T.ViewportDepthTextureNode(screenUV, null, this.depthImage)
  private readonly nearLimit = uniform(0.5)
  private readonly starts = new Map<number, number>()
  private readonly mesh: T.Mesh<T.PlaneGeometry, T.NodeMaterial>
  private readonly lens = uniform(new T.Vector4())
  private readonly front = uniform(new T.Vector4())
  private readonly actor = uniform(new T.Vector4())
  private readonly air = uniform(new T.Vector4())
  private readonly wave = uniform(new T.Vector4())
  private readonly blur = uniform(new T.Vector4())
  private readonly ctl = uniform(new T.Vector4())
  private readonly ink = uniform(new T.Vector4())

  constructor(s: Stage) {
    for (const start of [full, release, land, burst]) {
      const first = s.host.samples.find(v => (v.marks.Clock?.x ?? v.t) >= start)
      this.starts.set(start, first?.marks.game?.z ?? start * 60)
    }
    this.image.type = T.HalfFloatType
    this.image.minFilter = this.image.magFilter = T.LinearFilter
    const mat = new T.NodeMaterial()
    mat.vertexNode = vec4(positionGeometry.xy, 0, 1)
    mat.fragmentNode = wgslFn<Record<string, T.Node>>(lensShader)({
      depth: perspectiveDepthToViewZ(this.depth, cameraNear, cameraFar).negate(),
      nearLimit: this.nearLimit,
      uv: screenUV,
      buf: this.source,
      smp: sampler(this.source),
      air: this.air,
      actor: this.actor,
      front: this.front,
      lens: this.lens,
      wave: this.wave,
      blur: this.blur,
      ctl: this.ctl,
      ink: this.ink,
    })
    mat.transparent = true
    mat.blending = T.NoBlending
    mat.depthTest = mat.depthWrite = mat.fog = false
    this.mesh = new T.Mesh(new T.PlaneGeometry(2, 2), mat)
    this.mesh.name = 'Bloom Optics'
    this.mesh.layers.set(2)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 951
    this.mesh.visible = false
    s.host.root.add(this.mesh)
  }
  draw(s: Stage, f: Frame) {
    const m = f.marks,
      time = m.game?.x ?? s.t
    const { t, target, host } = s
    const lens = this.lens.value.set(0, 0, 0, 0),
      wave = this.wave.value.set(0, 0, 0, 0)
    const blur = this.blur.value.set(0, 0, 0, 0),
      ink = this.ink.value.set(0, 0, 0, 0)
    const front = this.front.value.set(0, 0, 0, 0),
      actor = this.actor.value.set(0, 0, 0, 0)
    const ctl = this.ctl.value.set(s.aspect, 0.05, 0, time)
    const project = (point: V, radius: number, strength: number, output: T.Vector4, limit: number) => {
      const z = -point.clone().applyMatrix4(host.camera.matrixWorldInverse).z
      if (output === lens) this.nearLimit.value = max(0.5, z - radius)
      if (z < 0.3) return
      const size = radius / (z * Math.tan(s.fov * 0.5 * rad) * 2)
      const p = point.clone().project(host.camera)
      output.set(0.5 + 0.5 * p.x, 0.5 - 0.5 * p.y, min(size, limit), strength)
    }
    // source advances these envelopes with unscaledDeltaTime, including the issue frame.
    const ageOf = (start: number) => (t < start ? -1 : (s.frame - this.starts.get(start)! + 1) / 60)
    const impact = (point: V, start: number, peak: number, span: number) => {
      const age = ageOf(start)
      if (age < 0 || age >= span) return
      project(point, 1, 0, blur, 1)
      if (blur.z > 0) blur.z = peak * (1 - age / span) ** 2
    }
    if (t > draw + 0.3 && t < release) {
      project(s.point, 1.1, 0.16 * smooth(draw + 0.3, full, t), lens, 0.6)
      ctl.z = 0.08
    } else if (t > gather + 0.2 && t < burst) {
      const k = smooth(gather + 0.2, drop, t) * (0.7 + 0.3 * smooth(drop, burst, t))
      project(add(target, up, 2.3), 5.5, 0.26 * k, lens, 0.6)
      ctl.z = 0.16 * k
    }
    impact(s.point, full, 0.32, 0.3)
    impact(s.launch, release, 0.5, 0.3)
    impact(add(target, up), land, 0.4, 0.3)
    impact(add(target, up, 2), burst, 1.18, 0.52)
    const a = t - land,
      b = t - burst
    if (a >= 0 && a < 0.04) ink.set(1, 0, 0.54, 0.35)
    else if (a >= 0.04 && a < 0.2) ink.y = 0.3 * (1 - (a - 0.04) / 0.16) ** 2
    const landing = ageOf(land),
      pulse = ageOf(burst)
    const when = b < 0 ? landing : pulse
    const span = b < 0 ? 0.45 : 0.7
    if (when >= 0 && when < span) {
      if (b < 0) project(target, 12, 0.045, wave, 1.6)
      else project(add(target, up), 2.4 * hitRadius, 0.09, wave, 1.6)
      const decay = (1 - sat(when / span)) ** 2
      ctl.y = max(wave.z * 0.16, 0.012)
      wave.z *= 1 - decay
      wave.w *= decay
    }
    // Input snapshots store the source driver's unscaled pulse, prior to render target
    // selection. Re-project any world radius if the user changes the viewpoint.
    if (m.scBlur && m.scWarp && m.scLens && m.scRipple && m.scLens4 && m.scRipple4 && m.scWarp4) {
      const aspect = m.scWarp.x / s.aspect
      const u = (x: number) => 0.5 + (x - 0.5) * aspect
      if (f.source && m.scBlurCenter) blur.set(m.scBlurCenter.x, m.scBlurCenter.y, m.scBlur.x, 0)
      else if (blur.z > 0) blur.z = m.scBlur.x
      const power = m.scLens4.x,
        drift = m.scRipple4.x
      if (f.source) {
        lens.set(u(m.scLens.x), m.scLens.y, m.scLens.z, power)
        this.nearLimit.value = max(0.5, m.scWarp.z)
        wave.set(u(m.scRipple.x), m.scRipple.y, m.scRipple.z, drift)
        ctl.y = m.scWarp.y
      } else {
        const charging = t < land
        if (power <= 0) lens.w = 0
        else project(charging ? s.point : add(target, up, 2.3), charging ? 1.1 : 5.5, power, lens, 0.6)
        wave.w = 0
        if (drift > 0) {
          const scale = (m.scRipple.z * 0.16) / max(0.0001, m.scWarp.y)
          project(b < 0 ? target : add(target, up), b < 0 ? 12 : hitRadius * 2.4, drift, wave, 1.6)
          ctl.y = max(0.012, 0.16 * wave.z)
          wave.z *= scale
        }
      }
      ctl.z = m.scWarp4.x
    }
    if (t < release && lens.w > 0) lens.z *= host.params.budSize ?? 1
    if (b >= 0 && b < hitLife) {
      const phase = min(1, (1.16 * b) / hitLife),
        rise = phase * (2 - phase)
      const span = (0.23 + rise) * hitRadius * 1.58,
        power = 7.4 * (1 - phase * phase)
      const z = -target.clone().applyMatrix4(host.camera.matrixWorldInverse).z
      this.air.value.set(z - 0.72 * span, 22 * b + 17, 0.48 + 0.18 * phase, 0)
      project(target, span, (1.96 * power) / 1080, front, 0.38)
      front.w = min(front.w, 0.29 * front.z)
      project(add(host.at(t - 1 / 60).hero, up, 0.74), 0.57, 1, actor, 0.226)
    }
    if (b >= 0) {
      if (b < 0.035) ink.set(1, 0, 1.765, 0.4)
      else if (b < 0.07) ink.y = 0.14
      else if (b < 0.2) ink.y = 0.1 * (1 - (b - 0.07) / 0.13) ** 2
    }
    this.mesh.visible = front.w + lens.w + wave.w + blur.z + ink.x + ink.y > 0.0001
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.depth.value.dispose()
    if (this.depth.value !== this.depthImage) this.depthImage.dispose()
    this.source.value.dispose()
    if (this.source.value !== this.image) this.image.dispose()
  }
}
