import * as T from 'three/webgpu'
import { attribute, texture, vec2, vec3, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { optics } from './optics.ts'
import { Batch } from './geometry.ts'
import { surface } from './shaders.ts'
import type { Clock } from './shaders.ts'

type V = T.Vector3
const { min, exp, cos, sin, sqrt, imul } = Math

const strikeFront = wgslFn(/* wgsl */ `
fn courtStrike(data:vec4f, fx:vec4f) -> vec4f {
  let p=data.xy; let r=dot(p,p); let k=data.z;
  var v=0.;
  if(k<.5) {
    v=(exp2(-r*9.)+exp2(-r*69.)*3.4)*saturate(1.-r);
  }else if(k<2.5) {
    let d=abs(p.y)+abs(p.x);
    v=saturate(1.-d)*(.36+step(p.y,.0)*.64);
  }else{
    v=saturate(1.-abs(p.y)*2.3)*(.31+.69*exp2(-p.y*p.y*48.));
  }
  return vec4f(fx.rgb*v*fx.w,0.);
}
`)

const crater = wgslFn(/* wgsl */ `
fn courtCrater(uv:vec2f, data:vec3f, age:f32, seed:f32, clock:f32) -> vec4f {
  let a=saturate(age/7.);
  let n=data.y; let n2=data.z;
  let r=length(uv-vec2f(.5))*2.;
  let depth=data.x*smoothstep(0.,.2,age/.09*1.2-r);
  let flash=exp(-age*9.);
  let shrink=smoothstep(.3,.95,a);
  let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
  let e=smoothstep(th,th+.10,depth+(n-.5)*(.10+.5*shrink))*(1.-smoothstep(.86,.97,a));
  let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
  let breathe=1.-.3*(.5+.5*sin(clock*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
  let tint=vec3f(.39,.66,.93);
  let energy=mix(tint,vec3f(1.15),core);
  var light=energy*e*(3.2*1.46*mix(1.,.6,shrink)+5.*flash)*breathe;
  let warm=depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
  light+=tint*warm*.5*(1.+3.*flash);
  let bloom=saturate(1.-r);
  light+=tint*bloom*bloom*flash*.9;
  let gone=smoothstep(.8,1.,a)*1.05;
  let eat=n*.72+depth*.28;
  let left=smoothstep(gone-.06,gone+.02,eat)*step(1e-4,1.05-gone);
  let dark=smoothstep(.03,.22,depth+(n2-.5)*.10)*.86*left;
  let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,depth);
  light+=tint*ember*.7*(1.-smoothstep(.9,1.,a));
  return vec4f(vec3f(.000929,.000929,.001238)*dark+light*left,dark);
}
`)

function hash(k: number) {
  const n = (imul(k, 747796405) + 2891336453) >>> 0
  return (imul(n ^ (n >>> 16), 2246822519) & 65535) / 65536
}

export async function impacts(
  h: Host,
  cue: Clock,
  eyeDepth: T.Node,
  height: (x: number, z: number, visual?: boolean) => number,
) {
  const lens = optics(h, cue, eyeDepth)
  const mat = surface('Strike front')
  mat.fragmentNode = strikeFront(attribute('courtUv', 'vec4'), attribute('courtFx', 'vec4'))
  const sparks = new Batch('Strike front', 107, 4096, mat)
  const scarMat = surface('Scar')
  scarMat.polygonOffset = true
  scarMat.polygonOffsetUnits = -1
  scarMat.polygonOffsetFactor = -1
  const scarTex = await new T.TextureLoader().loadAsync('fx/court/Scar.png')
  scarTex.minFilter = T.LinearMipmapLinearFilter
  scarTex.anisotropy = 8
  scarTex.wrapS = T.RepeatWrapping
  scarTex.wrapT = T.RepeatWrapping
  const uv = attribute('courtUv', 'vec4').xy.mul(0.5).add(0.5)
  const seed = attribute('courtUv', 'vec4').w
  const nuv = uv.mul(1.7).add(vec2(3.71, 1.93).mul(seed))
  const data = texture(scarTex, uv).g
  const n = texture(scarTex, nuv).a
  const n2 = texture(scarTex, nuv.mul(2.3).add(0.37)).a
  scarMat.fragmentNode = crater(uv, vec3(data, n, n2), cue.sub(6.55), seed, cue)
  const scar = new Batch('Crater', 70, 300, scarMat)
  sparks.mesh.layers.set(2)
  scar.mesh.layers.set(2)
  h.root.add(sparks.mesh, scar.mesh)

  const tint = new T.Vector3(0.31, 0.76, 1)
  const white = new T.Vector3(1, 1, 1)
  const p = new T.Vector3(),
    view = new T.Vector3(),
    right = new T.Vector3(),
    up = new T.Vector3()
  const origin = new T.Vector3(),
    ray = new T.Vector3(),
    perp = new T.Vector3(),
    end = new T.Vector3()
  const x = new T.Vector3(),
    y = new T.Vector3(),
    mid = new T.Vector3(),
    axis = new T.Vector3()
  const fire = new T.Vector3(),
    q = new T.Vector3(),
    camDir = new T.Vector3()

  function line(a: V, b: V, width: number, style: number, strength: number) {
    x.subVectors(b, a).multiplyScalar(0.5)
    y.crossVectors(x, view).normalize().multiplyScalar(width)
    mid.copy(a).add(x)
    sparks.quad(mid, x, y, style, tint, strength)
  }

  function hit(f: Frame, pos: V, r: number, age: number, serial: number) {
    if (age < 0 || age >= 0.65) return
    const cam = f.camera
    view.subVectors(cam.position, pos)
    const dist = view.length()
    if (dist < 0.68 || view.dot(camDir) > r) return
    lens.add(pos, r, age, serial)
    view.normalize()
    up.set(0, 1, 0).applyQuaternion(cam.quaternion)
    right.crossVectors(view, up).normalize()
    up.crossVectors(right, view)
    const u = age / 0.65,
      fade = 1 - u,
      flash = exp(-u * 8.4)
    const size = min(r * 0.56, 3.2) * (0.51 + 0.49 * flash)
    origin.copy(pos).addScaledVector(view, min(0.23, dist * 0.016))
    fire.copy(tint).lerp(white, 0.56)
    sparks.quad(
      origin,
      x.copy(right).multiplyScalar(size),
      y.copy(up).multiplyScalar(size),
      0,
      fire,
      flash * fade * 3.7,
    )
    for (let j = 0; j < 14; j++) {
      const id = serial * 17 + j * 37
      const h = hash(id),
        g = hash(id + 1),
        b = hash(id + 2)
      const a = j * 2.4 + g * 0.71
      ray.set(cos(a), 0, -sin(a))
      perp.set(ray.z, 0, -ray.x)
      const strength = (1.1 + g * 5.3) * fade * fade
      q.copy(pos)
      q.y += 0.14
      for (let l = 1; l <= 5; l++) {
        end.copy(pos).addScaledVector(ray, r * (0.32 + 0.68 * h) * l * 0.19)
        end.addScaledVector(perp, (hash(id + l) - 0.5) * r * 0.17)
        end.y = height(end.x, end.z) + 0.12
        line(q, end, 0.068, 4, strength)
        q.copy(end)
      }
      axis
        .copy(ray)
        .setY(g * 1.3)
        .normalize()
      const extent = r * (0.26 + 0.83 * b)
      q.copy(origin).addScaledVector(axis, extent * u * (1.68 - 0.68 * u))
      q.y -= u * u * 0.41
      end.copy(q).addScaledVector(axis, extent * 0.26 * (1 - 0.72 * u))
      line(q, end, 0.142, 2, strength * 1.15)
    }
  }

  function draw(f: Frame, center: V, front: V, side: V) {
    const t = cue.value
    lens.begin(f)
    camDir.set(0, 0, -1).applyQuaternion(f.camera.quaternion)
    for (let i = 0; i < 12; i += 3) {
      const a = i * 2.39996
      const r = 16 * sqrt((i + 0.45) / 12) * 0.84
      p.copy(center)
        .addScaledVector(side, cos(a) * r)
        .addScaledVector(front, sin(a) * r)
      hit(f, p, 2.9, t - Math.ceil((4.99 + i * 0.101) * 60) / 60, 1 + i / 3)
    }
    hit(f, center, 16, t - 6.55, 5)
    if (t >= 6.55 && t < 13.55) {
      const angle = 2.725,
        r = 16 * 0.54
      p.copy(center)
      p.y = 0.03
      x.set(cos(angle) * r, 0, sin(angle) * r)
      y.set(sin(angle) * r, 0, -cos(angle) * r)
      // Match the original terrain decal subdivision and its diagonal.
      for (let j = 0; j <= 16; j++) {
        for (let i = 0; i <= 16; i++) {
          const u = i / 8 - 1,
            v = j / 8 - 1
          const xx = p.x + u * x.x + v * y.x,
            zz = p.z + u * x.z + v * y.z
          const n = scar.count
          scar.vertex(xx, height(xx, zz, true) + 0.03, zz, u, v, 0, 0.473, tint, 1)
          if (i > 0 && j > 0) scar.face(n - 18, n - 17, n, n - 1)
        }
      }
    }
    lens.finish(f, center)
    scar.upload()
    sparks.upload()
  }
  function dispose() {
    lens.dispose()
    scarTex.dispose()
    scar.dispose()
    sparks.dispose()
  }
  return { draw, dispose }
}
