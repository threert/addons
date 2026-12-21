import * as T from 'three/webgpu'
import {
  uniform,
  wgslFn,
  uv,
  vec4,
  modelViewMatrix,
  positionLocal,
  cameraProjectionMatrix,
  attribute,
  float,
  normalWorld,
  positionWorld,
  cameraPosition,
} from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'
import type { Host, Frame } from '../../stage/player.ts'

export const playback = 'player'
export const tint = [0.65, 0.14, 1]
export const parameters = [
  {
    id: 'height',
    label: 'Center height',
    value: 7.3,
    min: 3,
    max: 11,
    step: 0.1,
  },
]

const tau = Math.PI * 2
const { sin, cos, pow, exp, max, min } = Math
const V = T.Vector3
const clamp = (x: number) => max(0, min(1, x))
const s = (a: number, b: number, t: number) => {
  const u = clamp((t - a) / (b - a))
  return u * u * (3 - 2 * u)
}
const pulse = (x: number, w: number) => exp(-(x * x) / (w * w))
function radius(t: number) {
  return (
    (0.02 +
      0.215 * s(0.04, 0.66, t) +
      0.46 * s(0.65, 0.88, t) +
      2.39 * s(0.91, 1.91, t) +
      0.6 * s(1.92, 4.46, t) +
      0.27 * pulse(t - 1.72, 0.24) +
      0.06 * sin(11 * t) * s(0.9, 2, t)) *
    (1 - s(4.53, 5.18, t) ** 2)
  )
}

// Polar turbulence in the disk and its lensed image. The shared radial scale
// is the radius of the black silhouette, in world units.
const hole = wgslFn(`
fn singularity(p:vec2f, clock:f32, energy:f32, intensityScale:f32)->vec4f {
  if (clock>=5.17) {return nova(p,clock-5.17,intensityScale);}
  let turn=.28+.14*sin(2.45*clock)+.4*smoothstep(4.32,5.2,clock);
  let q=vec2f(p.x*cos(turn)+p.y*sin(turn),p.y*cos(turn)-p.x*sin(turn));
  let r=max(length(q),.0001);
  let a=atan2(q.y,q.x);
  let cs=q/r;
  let aa=clamp(fwidth(r),.001,.17);
  if (r>4.79) {return vec4f(0.);}
  let t=clock+.45*smoothstep(4.3,5.2,clock);
  let near=1.-smoothstep(1.-aa,1.+aa,r);
  let d=r-1.;
  let drop=.15+.038*sin(3.1*t);
  let f=q.y+.063;
  let plane=vec2f(q.x,f/drop);
  let rr=length(plane);
  let az=atan2(plane.y,plane.x);
  // Light from the far side wraps over the pole. The lower image
  // is redshifted and much narrower.
  let bend=.105+.51*max(0.,cs.y)+.136*max(0.,-cs.y);
  let arc=d/bend;
  let field=mix(swirl(arc,a,t),.81,smoothstep(.016,.12,aa)*.55);
  let approach=clamp(.72-.58*cs.x+.15*sin(a*3.-t*2.),.18,1.48);
  let edge=abs(d);
  let ring=exp(-edge*38.)+1.36*exp(-edge*82.);
  let haze=exp(-edge*4.2);
  let faint=exp(-edge*1.45);
  let crescent=exp(-abs(arc-.32)*2.4)*smoothstep(-.02,.16,arc);
  let iris=vec3f(1.32,.09,.022);
  let violet=vec3f(.226,.041,1.03);
  let blue=vec3f(.22,.33,1.);
  let gold=vec3f(1.28,.41,.078);
  let hot=vec3f(1.33,.81,.32);
  var col=violet*.22*faint+vec3f(.57,.11,.46)*haze*.27;
  let halo=mix(iris,gold,field*.79)*field*field*crescent*approach*2.8;
  col+=halo+field*faint*violet*.18;
  col+=ring*approach*hot*2.+exp(-edge*13.)*gold*.46;
  col+=hot*pow(max(0.,field-1.),2.)*crescent*approach*4.;
  col+=blue*.53*exp(-abs(d-.083)*71.)*approach;
  col=col*(1.-near)+near*(vec3f(.002,.001,.009)+blue*.09*exp(-edge*14.)+gold*ring*.55);
  // Foreground plasma. Anisotropic filaments orbit and spiral inward.
  let disk=mix(swirl(rr,az,t),.87,smoothstep(.026,.115,aa)*.46);
  let front=1.-smoothstep(-.17,.09,f);
  let inDisk=smoothstep(.88,1.24,rr)*(1.-smoothstep(1.62,4.12,rr))*front;
  let strip=exp(-abs(rr-1.44)*2.25)+.31;
  let plasma=mix(vec3f(1.,.21,.057),hot,clamp(disk*disk*.45,0.,1.));
  let smear=exp(-abs(f+.13)*5.)*exp(-abs(q.x)*.51);
  col+=vec3f(.88,.24,.08)*smear*.37+violet*smear*.29;
  col+=plasma*inDisk*strip*disk*disk*3.45*(.94-.19*q.x);
  col+=gold*.56*inDisk*exp(-abs(rr-1.16)*23.);
  let sparks=pow(max(0.,cos(az*3.-t*5.+rr*2.)),5.);
  col+=inDisk*blue*sparks*.47;
  // Caustic light, strongest on approaching limb.
  let bright=length(q+vec2f(1.02,.24));
  col+=vec3f(.78,.23,.08)*.066/(.016+bright*bright);
  col+=hot*exp(-abs(f+.18)*65.-bright*2.);
  col+=violet*exp(-abs(f+.18)*19.-bright*1.1)*.5;
  // Dust crosses the outer lens in logarithmic spirals.
  let arms=a+2.79*log(max(r,.95))+t*1.68;
  let spiral=cos(arms*3.+cs.y*.41+.073*field);
  let dust=pow(max(spiral,0.),11.);
  let wisps=pow(max(cos(arms*3.+.51*cs.y+.22*field),0.),96.);
  let wrap=smoothstep(1.04,1.51,r)*(1.-smoothstep(1.79,3.88,r));
  let glow=field*.83+.13;
  let hue=mix(violet,gold,.35+.32*sin(arms*2.));
  col+=wrap*hue*glow*(dust*.26+wisps*.34);
  col+=wrap*blue*.042*field;
  let mask=max(near,max(1.-smoothstep(1.,1.85,r),inDisk*.83));
  let intensity=energy*(1.-smoothstep(3.83,4.79,r));
  let alpha=max(mask,min(1.,max(col.x,max(col.y,col.z))*1.86));
  return vec4f(col/max(alpha,.001)*intensity,alpha*intensityScale);
}
fn nova(p:vec2f,dt:f32,gain:f32)->vec4f{
  let a=atan2(p.y,p.x);
  let angle=.08*cos(dt*3.5)+.34;
  let q=vec2f(p.x*cos(angle)+p.y*sin(angle),p.y*cos(angle)-p.x*sin(angle));
  let r=max(length(p),.001);
  let squash=length(vec2f(q.x,q.y*3.5));
  let wave=3.72*(1.-exp(-3.8*dt));
  let fade=1.-smoothstep(.11,1.18,dt);
  let hot=vec3f(1.17,.78,.32);
  let white=vec3f(1.,.91,.69);
  let flame=vec3f(1.08,.154,.026);
  let petal=vec3f(.51,.096,1.24);
  let lilac=vec3f(.48,.47,1.35);
  let f=cloud(4.*p+vec2f(sin(a*3.),cos(a*3.))-dt*1.81);
  let n=cloud(8.*p+f*3.-dt*2.);
  let flameEdge=wave-r-.18*f-.32*n;
  let burn=exp(-abs(flameEdge)*4.1)*(.25+f*f*3.);
  let tail=exp(-abs(flameEdge-.48)*1.26);
  let edge=exp(-abs(flameEdge)*21.);
  let rim=exp(-abs(wave-r+.09)*44.);
  let cut=exp(-abs(wave-squash)*14.)+exp(-abs(wave-squash-.22)*24.)*.4;
  let cloudC=mix(flame,petal,smoothstep(.1,.81,dt+.11*f));
  var col=(cloudC*burn*.31+hot*edge*.75+petal*tail*.11+n*rim*lilac*.86)*fade;
  col+=hot*cut*fade*.87;
  let spikeLife=exp(-dt*2.58);
  let spines=abs(q.x*q.y)/r;
  let detail=cloud(vec2f(sin(a),cos(a))*19.+dt*.3);
  let rays=pow(detail,6.);
  col+=hot*exp(-r*1.18)*rays*5.*spikeLife;
  col+=lilac*exp(-1.3*r)*pow(abs(cos(6.*a)),25.)*spikeLife*1.35;
  col+=hot*exp(-abs(q.y)*83.-r*.64)*spikeLife*6.;
  col+=flame*exp(-abs(q.y)*10.-r*.72)*spikeLife*1.12;
  col+=white*exp(-spines*68.-r*1.3)*spikeLife*6.;
  col+=lilac*exp(-spines*14.-r*1.53)*spikeLife;
  col+=hot*exp(-r*2.8)*spikeLife*3.;
  col+=white*exp(-r*r*15.)*spikeLife*19.;
  col+=petal*exp(-r*1.12)*spikeLife*1.04;
  let alpha=min(1.,max(col.r,max(col.g,col.b))*.88);
  return vec4f(col/max(alpha,.001),alpha*gain*(1.-smoothstep(3.9,4.79,r))*(1.-smoothstep(1.1,1.56,dt)));
}
fn rand1(n:vec2f)->f32 {
  var p3=fract(vec3f(n.xyx)*vec3f(.1031,.103,.0973));
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
fn cloud(p:vec2f)->f32 {
  let f=fract(p);
  let k=f*f*(3.-2.*f);
  let i=floor(p);
  return mix(mix(rand1(i),rand1(i+vec2f(1.,0.)),k.x),
    mix(rand1(i+vec2f(0.,1.)),rand1(i+1.),k.x),k.y);
}
fn swirl(r:f32,a:f32,t:f32)->f32{
  let phase=a+2.65*t-r*1.85;
  let offset=vec2f(sin(phase),cos(phase));
  let n=cloud(offset*2.+vec2f(r*3.,r));
  let ring=r+.096*n+.019*sin(phase*3.+r*4.);
  let grain=cloud(offset*5.+vec2f(ring*10.+t*1.3,ring*2.));
  let filament=cloud(offset*9.+vec2f(ring*28.+t*3.,ring*3.));
  return (.26+.67*grain+.37*filament+.14*cos(ring*54.+t*5.))*(.55+n);
}
`)

type Tint = [number, number, number]
const am: Tint = [1.4, 0.24, 0.03],
  sun: Tint = [1.55, 0.73, 0.235],
  ivory: Tint = [1.3, 1.04, 0.67]
const plum: Tint = [0.58, 0.082, 1.38],
  lilac: Tint = [0.56, 0.4, 1.73],
  froth: Tint = [0.44, 0.74, 1.18]
const starShader = wgslFn(`
fn ink(u:vec2f, c:vec3f)->vec4f{
  if(u.y< -1.9){
    let x=abs(u.x);
    let line=.25*exp(-x*3.)+1.36*exp(-x*x*34.);
    let fringe=.38*exp(-abs(x-.49)*19.);
    let weight=select(0.,fringe,u.y< -2.9);
    return vec4f(c*(line+weight)*(1.-x*x),1.);
  }
  let r=length(u);
  let core=2.5*exp(-r*r*33.);
  let halo=.33*exp(-5.5*r);
  return vec4f(c*(core+halo)*max(0.,1.-r*r),1.);
}
`)

// A single dynamic batch of camera-facing quads and world-space ribbon
// strips. Intensities and widths are interpolated independently.
class Ink {
  geo = new T.BufferGeometry()
  mat = new T.MeshBasicNodeMaterial({
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    fog: false,
    forceSinglePass: true,
  })
  p = new T.BufferAttribute(new Float32Array(34000 * 3), 3).setUsage(T.DynamicDrawUsage)
  uv = new T.BufferAttribute(new Float32Array(34000 * 2), 2).setUsage(T.DynamicDrawUsage)
  c = new T.BufferAttribute(new Float32Array(34000 * 3), 3).setUsage(T.DynamicDrawUsage)
  idx = new T.BufferAttribute(new Uint16Array(17000 * 6), 1).setUsage(T.DynamicDrawUsage)
  right = new V()
  up = new V()
  look = new V()
  prev = new V()
  tan = new V()
  across = new V()
  i = 0
  j = 0
  constructor() {
    this.geo.setAttribute('position', this.p)
    this.geo.setAttribute('uv', this.uv)
    this.geo.setAttribute('tint', this.c)
    this.geo.setIndex(this.idx)
    this.mat.fragmentNode = starShader(uv(), attribute('tint', 'vec3'))
  }
  begin(cam: T.Camera) {
    this.i = this.j = 0
    this.right.setFromMatrixColumn(cam.matrixWorld, 0)
    this.up.setFromMatrixColumn(cam.matrixWorld, 1)
    this.look.setFromMatrixColumn(cam.matrixWorld, 2)
  }
  end() {
    for (const attr of [this.p, this.uv, this.c, this.idx]) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, attr === this.idx ? this.j : this.i * attr.itemSize)
      attr.needsUpdate = true
    }
    this.geo.setDrawRange(0, this.j)
  }
  pair(p: T.Vector3, x: number, y: number, z: number, u: number, c: Tint, w: number, join: boolean) {
    const i = this.i
    this.p.setXYZ(i, p.x - x, p.y - y, p.z - z)
    this.p.setXYZ(i + 1, p.x + x, p.y + y, p.z + z)
    this.uv.setXY(i, -1, u)
    this.uv.setXY(i + 1, 1, u)
    this.c.setXYZ(i, c[0] * w, c[1] * w, c[2] * w)
    this.c.setXYZ(i + 1, c[0] * w, c[1] * w, c[2] * w)
    if (join) {
      const a = this.idx.array,
        k = this.j
      a[k] = i - 2
      a[k + 1] = i - 1
      a[k + 2] = i
      a[k + 3] = i
      a[k + 4] = i - 1
      a[k + 5] = i + 1
      this.j += 6
    }
    this.i += 2
  }
  dot(p: T.Vector3, w: number, c: Tint, b: number, asp = 1, spin = 0) {
    const x = this.across
      .copy(this.right)
      .multiplyScalar(cos(spin) * w)
      .addScaledVector(this.up, sin(spin) * w)
    const y = this.tan
      .copy(this.up)
      .multiplyScalar(cos(spin) * w * asp)
      .addScaledVector(this.right, -sin(spin) * w * asp)
    this.pair(this.prev.copy(p).sub(y), x.x, x.y, x.z, -1, c, b, false)
    this.pair(this.prev.addScaledVector(y, 2), x.x, x.y, x.z, 1, c, b, true)
  }
  spark(p: T.Vector3, r: number, c: Tint, b: number, spin = 0.15) {
    this.dot(p, r * 0.39, c, b * 1.65)
    this.dot(p, r, c, b * 0.77, 0.058, spin)
    this.dot(p, r * 0.68, c, b * 0.71, 0.073, spin + Math.PI / 2)
  }
  line(p: T.Vector3, index: number, width: number, c: Tint, b: number, silk = false) {
    if (!index) this.across.copy(this.right)
    else this.across.crossVectors(this.tan.subVectors(p, this.prev), this.look).normalize()
    const n = this.across
    this.pair(p, n.x * width, n.y * width, n.z * width, silk ? -3 : -2, c, b, index > 0)
    this.prev.copy(p)
  }
}

// Faceted pieces of the local obsidian. Emission is directional, from
// the core to the fragment, with a cold reflected sky on unlit planes.
const shardShader = wgslFn(`
fn obsidian(p:vec3f,n:vec3f,eye:vec3f,source:vec3f,age:f32)->vec4f{
  let l=normalize(source-p);
  let h=normalize(l+normalize(eye-p));
  let light=max(0.,dot(n,l));
  let glint=pow(max(0.,dot(n,h)),23.);
  let sky=vec3f(.031,.079,.129)*(.5+n.y*.47);
  let fire=mix(vec3f(.67,.122,.044),vec3f(.271,.078,.64),smoothstep(0.,1.,l.y+.52));
  let rim=pow(light,4.);
  let bounce=(fire*light*.32+rim*fire*2.01)*(1.+.56*smoothstep(3.5,4.92,age));
  let sun=vec3f(1.,.72,.32)*glint*2.83;
  return vec4f(sky+bounce+sun,1.);
}
`)

export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group()
      const clock = uniform(0),
        energy = uniform(1),
        scale = uniform(1)
      const materials: T.Material[] = [],
        geometries: T.BufferGeometry[] = []
      const insert = (geo: T.BufferGeometry, mat: T.Material, order: number) => {
        materials.push(mat)
        geometries.push(geo)
        const mesh = new T.Mesh(geo, mat)
        object.add(mesh)
        mesh.frustumCulled = false
        mesh.renderOrder = order
        return mesh
      }
      const coreMat = new T.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        side: T.FrontSide,
        fog: false,
      })
      const origin = modelViewMatrix.mul(vec4(0, 0, 0, 1))
      coreMat.vertexNode = cameraProjectionMatrix.mul(origin.add(vec4(positionLocal.xy.mul(scale), 0, 0)))
      coreMat.fragmentNode = hole(uv().sub(0.5).mul(9.6), clock, energy, float(1))
      const core = insert(new T.PlaneGeometry(9.6, 9.6), coreMat, 3)
      const track = (t: number) => {
        const a = h.at(t)
        return (t < h.release ? a.marks.holdPoint : a.marks.center)?.clone() ?? a.bones.RightHand.clone()
      }

      // On the alternate camera a nearby wall masks the entire event.
      // Only let the light of the lens echo through it. Everything else
      // stays depth tested against the surroundings.
      const occluded = new T.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        depthFunc: T.GreaterDepth,
        fog: false,
      })
      occluded.vertexNode = coreMat.vertexNode
      occluded.fragmentNode = hole(uv().sub(0.5).mul(9.6), clock, energy, float(0.77))
      const echo = insert(new T.PlaneGeometry(9.6, 9.6), occluded, 3)
      const ink = new Ink()
      const strokes = insert(ink.geo, ink.mat, 2)
      let seed = 179
      const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
      const stars = Array.from({ length: 620 }, () => ({
        a: random() * tau,
        offset: random(),
        speed: random(),
        e: random() * 2 - 1,
        d: random(),
        intensity: random(),
        r: random(),
        roll: random() * tau,
        color: [am, sun, sun, lilac, plum, froth, ivory][Math.floor(random() * 7)],
      }))
      const launch = track(0.7)
      const stop = track(4.8)
      const foot = h.at(0.68).hero.clone()
      const path = Array.from({ length: 122 }, (_, i) => track(i / 90))
      const P = new V()
      const ring = (
        center: T.Vector3,
        r: number,
        y: number,
        start: number,
        end: number,
        w: number,
        c: Tint,
        b: number,
        n = 96,
        broken = false,
      ) => {
        for (let i = 0; i <= n; i++) {
          const u = i / n,
            a = start + u * (end - start)
          const x = broken ? sin(Math.PI * u) : 1
          const rd = r * (1 + 0.011 * sin(a * 3 + start) + 0.004 * cos(13 * a))
          P.set(center.x + cos(a) * rd, y + sin(a * 4) * 0.014, center.z + sin(a) * rd)
          ink.line(P, i, w * (0.24 + 0.76 * x), c, b * x, broken)
        }
      }

      const source = uniform(new V())
      const obsidian = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false })
      obsidian.fragmentNode = shardShader(positionWorld, normalWorld, cameraPosition, source, clock)
      const chip = new T.IcosahedronGeometry(1, 0)
      const shape = chip.getAttribute('position')
      for (let i = 0; i < shape.count; i++) {
        const x = shape.getX(i),
          y = shape.getY(i),
          z = shape.getZ(i)
        const d = 0.92 + 0.21 * sin(x * 6 + y * 5 + z * 3)
        shape.setXYZ(i, (x + 0.27 * y) * d, (y - 0.17 * z) * d, z * d)
      }
      chip.computeVertexNormals()
      geometries.push(chip)
      materials.push(obsidian)
      const fragments = new T.InstancedMesh(chip, obsidian, 150)
      fragments.instanceMatrix.setUsage(T.DynamicDrawUsage)
      object.add(fragments)
      fragments.frustumCulled = false
      fragments.renderOrder = 1
      const piece = new T.Object3D()

      return {
        object,
        update({ time: t }: Frame) {
          const pos = t > 5.13 ? stop : track(t)
          const beat = pulse(t - 1.64, 0.123) + pulse(t - 2.95, 0.139) + pulse(t - 4.45, 0.16)
          clock.value = t
          scale.value = t < 5.17 ? radius(t) * (1.19 + 0.075 * beat) : 4.35
          energy.value =
            0.85 +
            0.75 * pulse(t - 0.688, 0.125) +
            0.31 * pulse(t - 1.54, 0.23) +
            0.32 * beat +
            0.89 * s(4.2, 5.16, t)
          core.position.copy(pos)
          core.visible = t > 0.03 && t < 6.73

          echo.position.copy(pos)
          echo.visible = core.visible && t > 0.82
          ink.begin(h.camera)
          const cast = pulse(t - 0.71, 0.098)
          const settle = s(1.0, 1.61, t)
          const charge = s(0.025, 0.45, t) * (1 - s(0.71, 1.0, t))
          if (t < 1.5) {
            const hero = h.at(t)
            const launchfoot = t < 0.68 ? hero.hero : foot
            if (charge > 0) {
              // Run the invocation up from the surface to the hero's wrist.
              const held = hero.marks.holdPoint || launch
              for (let i = 0; i < 5; i++) {
                const a = (i * tau) / 5 + t * 5
                for (let j = 0; j <= 25; j++) {
                  const u = j / 25
                  const angle = a - 2.45 * u + 0.1 * sin(u * 11 + t * 8)
                  const d = (1 - u) * (0.73 + 0.35 * sin(u * 4.3)) + 0.11
                  P.lerpVectors(launchfoot, held, u)
                  P.x += cos(angle) * d
                  P.z += sin(angle) * d
                  P.y += 0.05 + 0.1 * sin(a + u * 5) - 0.95 * (1 - u)
                  ink.line(
                    P,
                    j,
                    0.036 + 0.052 * sin(Math.PI * u),
                    i % 2 ? am : lilac,
                    charge * 0.96 * sin(Math.PI * u),
                  )
                }
              }
              for (let i = 0; i < 88; i++) {
                const v = stars[i]
                const u = 1 - ((t * (0.92 + v.speed) + v.offset) % 1)
                const a = v.a - u * 1.76,
                  d = 0.21 + 1.23 * u * u
                P.set(d * cos(a), v.e * d, d * sin(a)).add(held)
                ink.dot(P, 0.022 + 0.089 * v.r, v.color, charge * (0.61 + v.intensity) * sin(Math.PI * u))
              }
              for (const key of ['LeftHand', 'RightHand']) {
                const hand = hero.bones[key]
                ink.spark(hand, 0.58, sun, 1.17 * charge, 1.06)
                ink.dot(hand, 0.36, plum, 0.35 * charge)
              }
            }
            // Ground seal and the cast impulse.
            const baseY = max(0.16, launchfoot.y - 0.87)
            const ground = s(0.03, 0.32, t) * (1 - s(0.67, 1.43, t))
            for (let i = 0; i < 4; i++) {
              const a = i * Math.PI * 0.5 + t * 4.2,
                r = 0.56 * s(0, 0.28, t) + 0.59 * s(0.31, 0.78, t) + 2.6 * s(0.69, 1.42, t)
              ring(launchfoot, r, baseY, a, a + 1.36, 0.145, am, 0.73 * ground, 25, true)
              ring(
                launchfoot,
                0.76 * r,
                baseY + 0.035,
                a * 0.99,
                a * 1 + 1.55,
                0.136,
                lilac,
                0.82 * ground,
                25,
                true,
              )
            }
            for (let i = 0; i < 63; i++) {
              const v = stars[i + 74]
              const u = (v.offset + t * (0.75 + 0.41 * v.speed)) % 1
              const a = v.a + t * 3
              const d = (0.57 + 0.51 * v.d) * (1 + 0.8 * s(0.7, 1.36, t))
              P.set(launchfoot.x + cos(a) * d, baseY + u * (0.45 + 1.16 * v.d), launchfoot.z + sin(a) * d)
              ink.dot(
                P,
                0.047 + 0.076 * v.intensity,
                i % 3 === 0 ? am : sun,
                ground * sin(Math.PI * u) * 0.85,
                1.86,
              )
            }
            if (cast > 0.003) {
              ink.spark(launch, 2.46, ivory, 3.26 * cast, 0.24)
              ink.dot(launch, 2.25, am, 0.85 * cast)
              ink.dot(launch, 5.74, lilac, 0.93 * cast, 0.013, 0.27)
            }
            for (let i = 0; i < 80; i++) {
              const v = stars[i]
              const u = clamp((t - 0.65 - v.offset * 0.06) / (0.19 + 0.36 * v.speed))
              if (u === 0 || u === 1) continue
              const d = (1 - (1 - u) ** 3) * (0.55 + 2.87 * v.d)
              for (let j = 0; j <= 2; j++) {
                const r = d * (1 - 0.14 * (2 - j))
                P.set(r * cos(v.a), v.e * r - 0.64 * u * u, r * sin(v.a)).add(launch)
                ink.line(P, j, 0.014 + 0.042 * v.r, v.color, j * (1 - u))
              }
            }
          }
          if (t > 0.69 && t < 1.61) {
            // History along the moving mark, with filaments entwined around it.
            const b = 1 - s(1.08, 1.59, t)
            for (let i = 0; i < 8; i++) {
              for (let j = 0; j <= 40; j++) {
                const u = j / 40
                const tm = max(0.694, min(t, 1.34) - (0.25 + i * 0.011) * (1 - u))
                const f = tm * 90,
                  k = Math.floor(f)
                P.lerpVectors(path[k], path[k + 1], f - k)
                const a = tm * 28 + (i * tau) / 8 - t * 8
                const d = (1 - u) * (0.19 + 0.121 * i) * b
                P.x += cos(a) * d
                P.y += sin(a) * d
                P.z += cos(a) * d
                ink.line(P, j, (0.094 + 0.165 * u) * b, i % 2 ? lilac : sun, b * u * 1.84)
              }
            }
            ink.spark(pos, 3.6, ivory, b * 2, 0.31)
            ink.dot(pos, 4.1, plum, b * 0.47)
          }

          const squeeze = s(4.3, 5.172, t)
          const orbitClock = t + 0.54 * squeeze
          const activity = s(1.05, 1.59, t) * (1 - s(4.89, 5.175, t))
          const rise = beat * 0.75
          const R = scale.value
          if (activity > 0.0001) {
            // Long, open streamlines behind the corona.
            const reach = s(1.02, 1.78, t) * (1 - squeeze ** 3)
            for (let i = 0; i < 17; i++) {
              const v = stars[i]
              const a0 = v.a - 1.37 * orbitClock
              const upper = i % 4 === 1
              const pitch = upper ? 0.87 : 0.23 + v.e * 0.54
              const length = 1.4 + v.speed * 2.24
              for (let j = 0; j <= 65; j++) {
                const u = j / 65
                const a = a0 + length * u
                const r = R * (1.02 + u * 0.83) + reach * u * u * (5 + v.r * 8)
                const y = sin(a + v.roll * 0.21) * pitch * r + v.e * 0.12 * r
                P.set(cos(a) * r, y, sin(a) * r).add(pos)
                const w = pow(sin(Math.PI * u), 1.45)
                const flicker = 0.67 + 0.32 * sin(a * 9 + 2 * t + sin(u * 33))
                ink.line(
                  P,
                  j,
                  (0.23 + 0.42 * v.r) * (0.16 + w) * reach,
                  i % 3 === 0 ? sun : i % 3 === 1 ? plum : lilac,
                  w * flicker * activity * (0.42 + v.intensity * 0.89) * (1 + rise + squeeze),
                  i % 2 === 0,
                )
              }
            }
            // A field of infalling comets with staggered phases and curved wakes.
            for (let i = 0; i < 530; i++) {
              const v = stars[i],
                speed = 0.32 + 0.46 * v.speed
              const u = 1 - ((v.offset + (orbitClock - 0.9) * speed) % 1)
              const intensity = activity * s(1, 0.79, u) * s(0, 0.24, u) * (0.27 + v.intensity * 1.72)
              if (intensity < 0.001) continue
              const trail = i < 117 || v.d > 0.87
              const count = trail ? 6 : 0
              for (let j = 0; j <= count; j++) {
                const x = count ? j / count : 1
                const z = u + (1 - x) * (0.051 + 0.15 * v.d)
                const a = v.a + 3.1 * z - orbitClock * 0.63
                const r = R * 0.96 + reach * z * (6 + v.r * 15)
                const elev = v.e * (i % 3 === 0 ? 0.99 : 0.38)
                P.set(cos(a) * r, elev * r + 0.27 * sin(2 * a), sin(a) * r).add(pos)
                if (trail) ink.line(P, j, (0.117 + 0.159 * v.r) * (0.17 + x), v.color, x * x * intensity)
              }
              if (i % 32 === 0) ink.spark(P, 1.28 + 0.52 * v.r, v.color, intensity, 0.31)
              else ink.dot(P, 0.12 + 0.29 * v.r, v.color, intensity)
            }
            // A pulse rolls off the horizon each time the accretion brightens.
            for (const start of [1.57, 2.88, 4.38]) {
              const u = (t - start) / 0.61
              if (u < 0 || u > 1) continue
              const grow = 1 - (1 - u) ** 2
              const power = s(0, 0.08, u) * s(1, 0.13, u)
              const rad = R + grow * 13
              ring(stop, rad, 0.09, tau * u, tau * (1 + u), 0.46, lilac, power * 0.89, 140)
              for (let j = 0; j < 3; j++) {
                const startAngle = 0.61 * u + 2.094 * j + start
                for (let i = 0; i <= 72; i++) {
                  const k = i / 72
                  const a = startAngle + 1.96 * k
                  const x = cos(a) * rad,
                    z = sin(a) * rad
                  P.set(x, 0.29 * x + 0.24 * z, z).add(pos)
                  ink.line(
                    P,
                    i,
                    0.32 + 0.21 * k,
                    j === 2 ? lilac : ivory,
                    sin(Math.PI * k) * power * 1.18,
                    true,
                  )
                }
              }
            }
            // A rotating funnel lifting drops away from the water.
            for (let i = 0; i < 11; i++) {
              const v = stars[i]
              for (let j = 0; j <= 34; j++) {
                const u = j / 34
                const r = R * 0.85 + reach * (0.75 + (6 + 6 * v.r) * (1 - u) ** 1.82)
                const a = v.a - 2.94 * u - orbitClock * 2.6
                P.set(pos.x + cos(a) * r, 0.08 + (pos.y + 0.32 * v.e) * u ** 1.42, pos.z + sin(a) * r)
                const k = sin(Math.PI * u)
                const b = (0.27 + 0.4 * v.intensity) * (0.73 + 0.25 * sin(u * 28 + t * 5))
                ink.line(
                  P,
                  j,
                  (0.22 + 0.34 * v.d) * k,
                  i % 3 === 0 ? am : froth,
                  b * activity * k,
                  i % 2 === 0,
                )
              }
            }
            for (let i = 0; i < 150; i++) {
              const v = stars[i + 411]
              const u = (v.offset + orbitClock * (0.53 + v.speed * 0.55)) % 1
              const r = R * 0.65 + reach * (0.26 + (5 + 6 * v.r) * (1 - u) ** 1.4)
              const a = v.a - 3.23 * u - orbitClock * 2.5
              const y = 0.08 + (pos.y + 0.32 * v.e) * u ** 1.36
              P.set(pos.x + cos(a) * r, y, pos.z + sin(a) * r)
              ink.dot(P, 0.135 + 0.26 * v.d, i % 3 ? froth : ivory, activity * sin(u * Math.PI) * 1.15, 1.42)
            }
          }
          if (t > 1.03 && t < 5.32) {
            const hot = settle * (1 - s(4.92, 5.28, t))
            const size = settle * (1 - 0.74 * squeeze)
            for (let i = 0; i < 10; i++) {
              const v = stars[i]
              const a = v.a - orbitClock * (2 + v.speed * 2)
              ring(
                stop,
                size * (6.6 + 5 * v.d),
                0.1,
                a,
                a + 1.22 + v.d,
                0.39,
                i % 3 ? froth : am,
                hot * 0.86,
                43,
                true,
              )
            }
            for (let i = 0; i < 3; i++) {
              const v = (orbitClock * 0.62 + i / 3) % 1
              ring(
                stop,
                (16 - 13 * v) * size,
                0.079,
                v * tau,
                v * tau + tau,
                0.15 + 0.21 * v,
                i % 2 ? lilac : plum,
                hot * sin(v * Math.PI) * 0.54,
                145,
              )
            }
          }

          fragments.visible = t > 1.1 && t < 5.13
          if (fragments.visible) {
            source.value.copy(pos)
            let count = 0
            for (let i = 0; i < 104; i++) {
              const v = stars[i + 205]
              const u = 1 - (((orbitClock - 1.14) * (0.22 + 0.158 * v.d) + v.offset + 1) % 1)
              const a = v.a - 1.61 * orbitClock + 1.47 * u
              const height = (i % 4 === 0 ? 1 : 0.63) * v.e
              const d = R * 0.92 + (0.8 + u * (7 + 9 * v.speed)) * (1 - squeeze * squeeze)
              const z = s(0, 0.21, u) * s(1, 0.83, u) * s(1.14, 1.99, t) * (1 - s(4.77, 5.13, t))
              const r = (0.095 + 0.553 * v.r ** 2) * z
              if (r < 0.023) continue
              piece.position.set(d * cos(a), max(-pos.y + 0.37, height * d + sin(2 * a)), d * sin(a)).add(pos)
              piece.rotation.set(t * 2.8 + v.roll, a, a * 2 + v.roll)
              piece.scale.set(r * (0.57 + 0.33 * v.d), r * (1.3 + v.intensity), r * 0.55)
              piece.updateMatrix()
              fragments.setMatrixAt(count++, piece.matrix)
              if (i % 3 === 0) {
                piece.position.x -= sin(a) * 1.61 * r
                piece.position.y += 1.6 * r
                piece.position.z += cos(a) * 2 * r
                piece.rotation.y += 1.4
                piece.scale.multiplyScalar(0.39)
                piece.updateMatrix()
                fragments.setMatrixAt(count++, piece.matrix)
              }
            }
            fragments.count = count
            fragments.instanceMatrix.needsUpdate = true
          }

          // Final infall, then conversion into a thin incandescent shock.
          if (t > 4.57 && t < 5.17) {
            const u = clamp((t - 4.57) / 0.6)
            for (let i = 0; i < 72; i++) {
              const v = stars[i]
              const b = sin(u * Math.PI) * (0.62 + v.intensity) * s(0, 0.42, u)
              const angle = v.a + 0.38 * u
              const r = R + pow(1 - u, 1.74) * (7 + v.r * 22)
              for (let j = 0; j <= 6; j++) {
                const f = j / 6
                const l = r + (1 - f) * (2 + 8 * v.d)
                const a = angle + 0.21 * (1 - f)
                P.set(l * cos(a), l * v.e, l * sin(a)).add(stop)
                ink.line(P, j, 0.14 + 0.21 * f, i % 3 === 0 ? ivory : v.color, b * f * f)
              }
            }
            ink.spark(stop, 8.41, ivory, 4 * pulse(u - 0.99, 0.19), 0.45)
          }
          if (t >= 5.17) {
            const time = t - 5.17
            const age = clamp(time / 1.7)
            const impulse = 1 - exp(-3.85 * time)
            const energy = 1 - s(0.13, 1.06, time)
            if (time < 1.06)
              for (let i = 0; i < 12; i++) {
                const v = stars[i + 207]
                const angle = v.a + time
                for (let j = 0; j <= 62; j++) {
                  const u = j / 62
                  const a = angle + (1.1 + v.speed * 2.87) * u
                  const r = impulse * (12 + v.d * 9)
                  const y = sin(a + 0.19) * r * 0.41 + v.e * 0.73
                  P.set(cos(a) * r, y, sin(a) * r).add(stop)
                  const k = sin(Math.PI * u)
                  ink.line(
                    P,
                    j,
                    k * (0.37 + 0.69 * v.intensity),
                    i % 3 === 0 ? ivory : i % 2 ? lilac : am,
                    k * energy * 1.25,
                    true,
                  )
                }
              }
            for (let i = 0; i < 605; i++) {
              const v = stars[i]
              const delay = v.offset ** 3 * 0.31
              const u = clamp((time - delay) / (0.53 + v.speed * 1.19))
              if (u === 0 || u === 1) continue
              const b = s(1, 0.43, u) * (0.37 + v.intensity * 1.19) * (1 - s(0.74, 1, age))
              const r = (3 + v.d ** 1.16 * 20) * (1 - exp(-u * 3.42))
              const fall = 7.6 * (time - delay) ** 2
              const l = 1 + 4 * v.intensity
              const streak = i % 3 === 0
              for (let j = 0; j <= (streak ? 5 : 0); j++) {
                const f = streak ? j / 5 : 1
                const d = r - (1 - f) * l * (1 - u) ** 2
                const a = v.a + u * v.e * 0.39 + (1 - f) * 0.04
                const y = v.e * d * (i % 5 === 0 ? 1.67 : 0.58) - fall * (1 - (1 - f) * 0.16)
                P.set(cos(a) * d, y, sin(a) * d).add(stop)
                if (streak) ink.line(P, j, (0.14 + 0.27 * v.r) * (0.24 + f), v.color, f * f * b * 1.37)
              }
              if (P.y < 0) continue
              if (i % 33 === 0) ink.spark(P, 1.4 + v.d, v.color, b * 1.26, 0.26 + 0.2 * u)
              else ink.dot(P, 0.13 + v.r * 0.39, v.color, b * 1.26)
            }
            if (time > 0.07)
              for (let i = 0; i < 8; i++) {
                const u = clamp((time - 0.072 - i * 0.057) / 1.16)
                if (!u || u === 1) continue
                const r = 1.1 + (1 - (1 - u) ** 3) * 18
                ring(
                  stop,
                  r,
                  0.12,
                  tau * u,
                  tau * (1 + u),
                  i % 2 ? 0.38 : 0.82,
                  i % 3 === 0 ? lilac : sun,
                  s(0, 0.04, u) * s(1, 0.15, u) * (i % 2 ? 1.14 : 0.74),
                  125,
                )
              }
          }

          ink.end()
          strokes.visible = ink.j > 0
        },
        dispose() {
          fragments.dispose()
          for (const m of materials) m.dispose()
          for (const g of geometries) g.dispose()
        },
      }
    },
  })
}
