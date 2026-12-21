import * as T from 'three/webgpu'
import { positionLocal, screenCoordinate, screenUV, uniform, vec4, viewportTexture, wgslFn } from 'three/tsl'
import { mesh, RAD, sat, sceneDepth, smooth, surface, type Draw, type Timeline } from './core.ts'

// This is the game's live lens pass (Post_RadialBlur, AirWake, ExposurePulse).
// All centres, thicknesses and occlusion tests refer to the current camera.
// The main camera alone sees this pass. The arena mirror sees the 3D fire.
const lensProgram = wgslFn(`
fn explosionLens(
  screen:vec2f, pixel:vec2f, frame:texture_2d<f32>, bilinear:sampler, wall:f32,
  params:vec4f, blur:vec3f, ripple:vec4f, hole:vec3f, phase:vec3f,
  ends:mat4x4f, shapes:mat4x4f, depths:mat4x4f, shelter:vec4f
)->vec4f {
  let aspect=vec2f(params.x,1.);
  let p=screen*aspect;
  var coord=screen;
  var offset=vec2f(0.);
  if(ripple.w>0.){
    let d=(screen-ripple.xy)*aspect;
    let r=length(d)+1e-5;
    let x=(r-ripple.z)/max(params.y,1.e-4);
    coord-=d/r/aspect*(x*exp(-x*x)*2.33*ripple.w);
    let ratio=r/max(.0001,ripple.z);
    if(ripple.w>.004 && ripple.z>.02 && ratio<1.1 && ratio>.21){
      let n=d/r;
      let cycle=17.*params.z;
      let curl=sin(n.x*12.+cycle)*sin(n.y*16.-.72*cycle);
      let edge=(ratio-.78+.057*curl)*6.;
      let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
      offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
    }
  }
  for(var i=0; i<i32(params.w); i++) {
    let ab=ends[i];
    let s=shapes[i];
    let axis=ab.zw-ab.xy;
    let u=saturate(dot(p-ab.xy,axis)/max(1.e-7,dot(axis,axis)));
    let v=(p-ab.xy-axis*u)/max(.002,mix(s.x,s.y,u));
    let rr=dot(v,v);
    if(rr>=1.){continue;}
    let d=depths[i];
    let front=1./mix(1./d.x,1./d.y,u)-d.z*.72;
    let exposed=smoothstep(front-.54,front+.23,wall);
    let radial=sqrt(max(1.e-7,rr));
    let n=v/radial;
    let clock=s.w;
    let swirl=sin(6.4*v.x+3.6*v.y+u*11.+clock*1.3)*cos(5.8*v.y-2.2*v.x+clock*.87);
    let wave=radial-d.w+.082*swirl;
    let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
    let heat=sin(17.*v.y+u*31.+clock*1.84+swirl*2.)*.38+.62*swirl;
    let gate=smoothstep(.083,d.w*.71,radial)*(1.-smoothstep(.78,1.,radial));
    offset+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*s.z*(1.-.28*u);
  }
  let edgeDist=min(screen,vec2f(1.)-screen)*aspect;
  var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
  if(shelter.w>0.){
    let scale=vec2f(1.,.49)/max(.005,shelter.z);
    let nearActor=(p-shelter.xy)*scale;
    gain*=smoothstep(.61,1.26,min(length(nearActor),length(nearActor+offset*scale)));
  }
  coord+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
  var c=vec3f(0.);
  if(blur.z>.00001) {
    let delta=coord-blur.xy;
    let s=blur.z*saturate(length(delta)/.4);
    let noise=fract(52.9829189*fract(dot(pixel,vec2f(.06711056,.00583715))));
    let dither=noise*s*.1;
    let a=coord+delta*(dither-.2*s);
    let b=coord+delta*(dither-.08*s);
    let fringe=(coord-vec2f(.5))*(s*.05);
    for(var i=0;i<3;i++) {
      let j=f32(i)*fringe;
      c[i]=(textureSampleLevel(frame,bilinear,a+j,0.)[i]+3.*textureSampleLevel(frame,bilinear,b+j,0.)[i])*.25;
    }
  }else {
    c=textureSampleLevel(frame,bilinear,coord,0.).rgb;
  }
  if(phase.x+phase.y+phase.z>.001){
    let r=length((screen-hole.xy)*aspect)/clamp(hole.z,.062,.67);
    let halo=exp2(-1.8*r*r);
    let centre=exp2(-9.4*r);
    let iris=phase.x*(.31-.23*halo);
    let pulse=.18*phase.x+.72*phase.y+phase.z;
    c*=1.-iris+.39*pulse*halo;
    c+=vec3f(1.,.52,.159)*pulse*(.042+.74*halo+1.45*centre)+vec3f(1.,.9,.79)*centre*phase.z;
  }
  return vec4f(c,1.);
}`)

export function optics(root: T.Object3D, timing: Timeline): Draw {
  const lens = viewportTexture()
  const params = uniform(new T.Vector4())
  const blur = uniform(new T.Vector3())
  const ripple = uniform(new T.Vector4())
  const hole = uniform(new T.Vector3())
  const phase = uniform(new T.Vector3())
  const ends = uniform(new T.Matrix4()),
    shapes = uniform(new T.Matrix4()),
    depths = uniform(new T.Matrix4())
  const actor = uniform(new T.Vector4())
  const m = surface(
    lensProgram(
      screenUV,
      screenCoordinate,
      lens,
      lens,
      sceneDepth,
      params,
      blur,
      ripple,
      hole,
      phase,
      ends,
      shapes,
      depths,
      actor,
    ),
  )
  m.vertexNode = vec4(positionLocal.xy, 0, 1)
  m.depthTest = false
  const plane = mesh(root, 'Heat and impact lens', 12000, new T.PlaneGeometry(2, 2), m)
  plane.layers.set(2)
  plane.frustumCulled = false
  const targets = new Set<T.Texture>()
  plane.onBeforeRender = renderer => {
    const gpu = renderer as unknown as T.WebGPURenderer
    targets.add(lens.getTextureForReference(gpu.getRenderTarget() ?? gpu.getCanvasTarget()))
  }
  m.addEventListener('dispose', () => {
    for (const target of targets) target.dispose()
    targets.clear()
  })
  const p = new T.Vector3(),
    q = new T.Vector3(),
    a = new T.Vector3(),
    b = new T.Vector3()
  return (f, time) => {
    const { t, game, cast, guide, land, pit, jet, fire } = time
    plane.visible = false
    if (cast < 0 || jet >= 2.74) return
    const cam = f.camera
    const aspect = cam.aspect
    const focal = 0.5 / Math.tan(cam.fov * RAD * 0.5)
    const at = timing.target
    function project(out: T.Vector3, point: T.Vector3, y: number) {
      q.copy(point)
      q.y += y
      q.applyMatrix4(cam.matrixWorldInverse)
      const z = -q.z
      q.applyMatrix4(cam.projectionMatrix)
      out.set(0.5 + 0.5 * q.x, 0.5 - 0.5 * q.y, z)
      return z
    }
    function pulse(y: number, strength: number, age: number, duration: number) {
      if (age < 0 || age >= duration || project(p, at, y) < 0.3) return
      blur.value.set(
        Math.max(-0.5, Math.min(1.5, p.x)),
        Math.max(-0.5, Math.min(1.5, p.y)),
        strength * (1 - age / duration) ** 2,
      )
    }
    let width = 0
    function ring(radius: number, strength: number, age: number, duration: number) {
      if (age < 0 || age >= duration || project(p, at, 0) < 0.3) return
      const rr = Math.min(1.6, (radius * focal) / p.z)
      const f = (1 - age / duration) ** 2
      ripple.value.set(p.x, p.y, rr * (1 - f), strength * f)
      width = Math.max(0.012, 0.16 * rr)
    }
    let count = 0
    function wake(head: number, tail: number, radius: number, power: number, clock: number, throat: number) {
      if (
        count >= 4 ||
        power < 0.08 ||
        radius <= 0 ||
        project(a, at, head) < 0.65 ||
        project(b, at, tail) < 0.45
      )
        return
      const ra = Math.min(0.38, (radius * focal) / a.z),
        rb = Math.min(0.38, (radius * focal) / b.z)
      const r = Math.max(ra, rb)
      if (r < 0.004) return
      const strength = Math.min(0.024, (1.96 * power) / 1080, 0.29 * r) * sat((a.z - 0.65) / 1.65)
      ends.value.elements.splice(count * 4, 4, a.x * aspect, a.y, b.x * aspect, b.y)
      shapes.value.elements.splice(count * 4, 4, ra, rb, strength, clock)
      depths.value.elements.splice(count * 4, 4, a.z, b.z, radius, throat)
      count++
    }
    blur.value.set(0, 0, 0)
    ripple.value.set(0, 0, 0, 0)
    phase.value.set(0, 0, 0)
    const advance = 1 / 60
    if (cast < 0.4) ring(28.8, 0.03, cast + advance, 0.4)
    if (guide >= 0 && guide < 0.3) pulse(78 * 0.76, 0.3, guide + advance, 0.3)
    if (land >= 0 && t < timing.blast) {
      const age =
        pit < 0
          ? (land * 0.12) / (timing.strike - timing.land)
          : 0.12 + (pit * 0.1) / (timing.blast - timing.strike)
      const black = t + 1e-6 < timing.warmFlash
      const invert = !black && age < 0.12
      if (project(p, at, invert ? 8.7 : 1.5) > 0.3) {
        const radius = ((black ? 13.2 : invert ? 20.4 : 24) * focal) / p.z
        hole.value.set(p.x, p.y, radius)
        phase.value.set(black ? 1 : 0, invert ? 1 : 0, age >= 0.12 ? 0.85 * sat((0.22 - age) / 0.1) ** 2 : 0)
      }
    }
    if (fire >= 0 && fire < 1.61) {
      const expand = 1 - Math.exp(-fire * 8.2)
      wake(
        3 + 8 * expand,
        3,
        19.44 * timing.art.fireball * (0.34 + 0.66 * expand),
        10.6 * (1 - smooth(0.44, 1.61, fire)),
        fire * 15,
        0.72,
      )
    }
    if (pit >= 0 && pit < 1.57) {
      // The game's unscaled lens clock advances through the brief hit stop.
      // The change in ring radius between the impact frames gives its offset.
      const unscaled = pit + advance + Math.min(0.115, pit * 5)
      ring(43.2, 0.12, unscaled, 0.45)
      pulse(2, 0.704, unscaled, 0.49)
      const u = pit / 1.57
      const k = sat(u * 1.85)
      wake(0, 0, 24 * 1.58 * (0.23 + k * (2 - k)), 13.2 * (1 - k * k), pit * 22 + 17, 0.48 + 0.18 * k)
      if (u < 0.81) wake(0, 24 * 0.79, 24 * 0.69, 6 * (1 - u), pit * 13, 0.42)
    }
    if (jet >= 0) {
      const unscaled = jet + advance + Math.min(0.067, Math.max(0, jet - advance) * 1.5)
      ring(24, 0.06, unscaled, 0.45)
      pulse(6, 0.605, unscaled, 0.3)
      const expand = 1 - Math.exp(-jet * 5.8)
      wake(
        4.2 + 60 * expand,
        4.2,
        12 * timing.art.plumeWidth * (0.34 + 0.66 * expand),
        7.4 * (1 - smooth(1.18, 2.74, jet)),
        15 * jet,
        0.67,
      )
    }
    actor.value.set(0, 0, 0, 0)
    if (count > 0 && project(p, f.hero, 0.74) > 0.25)
      actor.value.set(p.x * aspect, p.y, Math.min(0.226, (0.57 * focal) / p.z), p.z)
    params.value.set(aspect, width, game, count)
    plane.visible =
      count > 0 || ripple.value.w > 0.00001 || blur.value.z > 0.00001 || phase.value.lengthSq() > 0.000001
  }
}
