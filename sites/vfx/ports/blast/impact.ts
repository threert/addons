import * as T from 'three/webgpu'
import { attribute, positionView, uniform, uv, vec4, wgslFn } from 'three/tsl'
import {
  curve,
  mesh,
  random,
  RAD,
  sat,
  sceneDepth,
  smooth,
  surface,
  TAU,
  type Draw,
  type Timeline,
} from './core.ts'
import { cards } from './particles.ts'
import type { Stamp } from './crust.ts'

const dustProgram = wgslFn(`
fn strikeFront(coord:vec2f,tint:vec4f,t:f32,eyeDepth:f32,wallDepth:f32)->vec4f {
  let p=coord*2.-vec2f(1.);
  let r=dot(p,p);
  let st=p*1.97+vec2f(t);
  let n=shiftNoise(st);
  let w=shiftNoise(st*2.3+vec2f(n-t*.32));
  let field=.56*n+.31*w+.13*shiftNoise(st*6.8-vec2f(w));
  let a=saturate(1.-r)*smoothstep(.04,.61,field-.35*r)*tint.a
        *saturate((wallDepth-eyeDepth)*1.1)*smoothstep(.7,3.,eyeDepth);
  return vec4f(tint.rgb*(.49+field+.37*p.y)*a,a);
}
fn shiftHash(i:vec2f)->f32 {
  let p=fract(vec3f(i,7.3)*.3183099+vec3f(.1))*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn shiftNoise(p:vec2f)->f32 {
  let i=floor(p); let x=fract(p);
  let f=x*x*(vec2f(3.)-2.*x);
  return mix(mix(shiftHash(i),shiftHash(i+vec2f(1.,0.)),f.x),
             mix(shiftHash(i+vec2f(0.,1.)),shiftHash(i+vec2f(1.)),f.x),f.y);
}`)

const strikeProgram = wgslFn(`
fn strikeFlash(coord:vec2f,tint:vec4f,kind:f32)->vec4f {
  let p=coord*2.-vec2f(1.);
  let r=dot(p,p);
  let v=select((exp2(-r*9.)+exp2(-r*69.)*3.4)*saturate(1.-r),
                exp2(-p.y*p.y*9.)*saturate(1.-p.x*p.x),kind>.5);
  return vec4f(tint.rgb*v*tint.a,0.);
}`)
function hash(i: number) {
  let n = (Math.imul(i, 747796405) + 2891336453) >>> 0
  n = Math.imul(n ^ (n >>> 16), 2246822519)
  return (n & 65535) / 65536
}

function dust(root: T.Object3D, timing: Timeline, bed: Stamp): Draw {
  const plume = surface(
    dustProgram(
      uv(),
      attribute('particleTint', 'vec4'),
      attribute('particlePhase', 'float'),
      positionView.z.negate(),
      sceneDepth,
    ),
  )
  const ash = cards(root, 'Impact dust', 38, 3007, plume, true)
  const ray = cards(
    root,
    'Strike front',
    15,
    3008,
    surface(strikeProgram(uv(), attribute('particleTint', 'vec4'), attribute('particlePhase', 'float'))),
    true,
  )
  ash.batch.layers.set(2)
  ray.batch.layers.set(2)
  const p = new T.Vector3(),
    dir = new T.Vector3()
  return (f, { pit }) => {
    ash.reset(f.camera)
    ray.reset(f.camera)
    if (pit >= 0 && pit < 1.57) {
      const u = pit / 1.57,
        v = 1 - Math.exp(-u * 4.7)
      const alpha = 0.79 * (1 - u * u) * sat(u * 20),
        blend = 0.56 * (1 - v)
      const flash = Math.exp(-u * 8.4)
      const size = 6.4 * (0.51 + 0.49 * flash)
      ray.push(p.set(0, 0, 0), size, size, 0, flash * (1 - u) * 3.7, 1, 0.6656, 0.5798, 0)
      for (let i = 0; i < 38; i++) {
        const seed = 17 + i * 13,
          g = hash(seed),
          h = hash(seed + 5)
        const theta = ((i + h * 0.63) * TAU) / 38
        const r = 24 * (0.15 + v * (0.76 + 0.32 * h))
        const s = 24 * (0.08 + 0.19 * v) * (0.73 + 0.56 * g)
        p.set(r * Math.cos(theta), s * (0.24 + u * g) - timing.target.y, -r * Math.sin(theta))
        p.y += bed.height(p.x, -p.z)
        ash.push(
          p,
          s * 2.84,
          s * 3.34,
          0,
          alpha,
          0.23 + 0.77 * blend,
          0.247 - 0.007 * blend,
          0.285 - 0.24 * blend,
          (seed % 31) + pit * 0.85,
        )
      }
      for (let j = 0; j < 14; j++) {
        const seed = 17 + j * 37,
          h = hash(seed),
          g = hash(seed + 1),
          b = hash(seed + 2)
        const a = j * 2.4 + g * 0.71
        dir.set(Math.cos(a), g * 1.3, -Math.sin(a)).normalize()
        const r = 24 * (0.26 + 0.83 * b),
          length = r * 0.03 * (1 - 0.72 * u)
        p.copy(dir).multiplyScalar(r * u * (1.68 - 0.68 * u) + 0.5 * length)
        p.y -= u * u * 3
        const vx = dir.dot(ray.right),
          vy = dir.dot(ray.up)
        ray.push(
          p,
          length * Math.hypot(vx, vy),
          2 * (0.042 + 0.055 * h),
          Math.atan2(vy, vx),
          (1.1 + g * 5.3) * (1 - u) ** 2 * 1.15,
          1,
          0.24,
          0.045,
          1,
        )
      }
    }
    ash.finish()
    ray.finish()
  }
}

function rockGeometry(seed: number) {
  const rng = random(seed)
  const pts: T.Vector3[] = []
  for (let i = 0; i < 11; i++) {
    const y = rng() * 2 - 1,
      a = rng() * 6.2832,
      s = Math.sqrt(1 - y * y)
    pts.push(
      new T.Vector3(s * Math.cos(a), y * 0.68, -s * Math.sin(a) * 0.85).multiplyScalar(0.34 + 0.16 * rng()),
    )
  }
  const positions: number[] = []
  const n = new T.Vector3(),
    temp = new T.Vector3()
  for (let a = 0; a < 11; a++)
    for (let b = a + 1; b < 11; b++)
      for (let c = b + 1; c < 11; c++) {
        n.subVectors(pts[b], pts[a]).cross(temp.subVectors(pts[c], pts[a]))
        if (n.lengthSq() < 1e-8) continue
        n.normalize()
        let front = false,
          back = false
        for (let i = 0; i < 11; i++) {
          if (i === a || i === b || i === c) continue
          const d = n.dot(temp.subVectors(pts[i], pts[a]))
          if (d > 1e-5) front = true
          if (d < -1e-5) back = true
        }
        if (front && back) continue
        positions.push(...pts[a].toArray(), ...pts[front ? c : b].toArray(), ...pts[front ? b : c].toArray())
      }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  return geo
}
function stones(root: T.Object3D, timing: Timeline): Draw {
  const material = surface(vec4(0.1, 0.035, 0.02, 1), T.FrontSide)
  const batches = [1, 2].map(i => {
    const batch = new T.InstancedMesh(rockGeometry(i), material, 32)
    batch.name = 'Explosion / Debris ' + i
    batch.frustumCulled = false
    batch.instanceMatrix.setUsage(T.DynamicDrawUsage)
    batch.renderOrder = 3003
    root.add(batch)
    return batch
  })
  const rng = random(271991)
  const spin = () => new T.Vector3(rng(), rng(), rng())
  const bank = Array.from({ length: 36 }, (_, i) => {
    const lift = i >= 16,
      big = i < 8
    const born = lift ? Math.max(0, i - 21) / 10 : big ? 0.02 : 0.04
    const life = lift ? 1.1 + 0.8 * rng() : big ? 1.3 + 0.9 * rng() : 1.2 + 0.8 * rng()
    const size = lift ? 1 + 1.8 * rng() : big ? 2.2 + 2.8 * rng() : 1.4 + 2 * rng()
    const a = rng() * TAU,
      u = Math.sqrt(rng())
    const r = lift ? 15.4 * Math.sqrt(0.16 + 0.84 * u * u) : (big ? 12 : 14.4) * u
    const angle = Math.atan(u * Math.tan((big ? 50 : 62) * RAD))
    const speed = big ? 26 + 26 * rng() : 22 + 24 * rng()
    const vr = lift ? 2 * rng() : speed * Math.sin(angle)
    const vz = lift ? 22 : speed * Math.cos(angle)
    return {
      born,
      life,
      size,
      a,
      r,
      vr,
      vz,
      lift,
      batch: batches[!lift && !big ? 1 : 0],
      angular: spin().multiplyScalar(6).addScalar(-3),
      rotation: spin().multiplyScalar(TAU),
    }
  })
  const obj = new T.Object3D()
  const shrink = curve(0, 1, 0.85, 1, 1, 0)
  const rising = curve(0, 0.2, 0.2, 1, 0.8, 1, 1, 0)
  return (_, { fire, jet }) => {
    for (const batch of batches) batch.count = 0
    if (timing.art.debrisSize <= 0) {
      for (const batch of batches) batch.visible = false
      return
    }
    for (const row of bank) {
      const { lift, born, life, a, r, vr, vz, angular, rotation, size, batch } = row
      const t = (lift ? jet : fire) - born
      if (t < 0 || t >= life) continue
      const theta = a + (lift ? 1.2 * t - timing.rotations.plume : -timing.rotations.dome)
      const dist = r + vr * t
      obj.position.set(
        Math.sin(theta) * dist,
        (lift ? 0.6 : 1) + vz * t - (lift ? 0 : 14.715 * t * t),
        -Math.cos(theta) * dist,
      )
      obj.rotation.set(rotation.x + t * angular.x, rotation.y + t * angular.y, rotation.z + t * angular.z)
      obj.scale.setScalar(size * (lift ? rising(t / life) : shrink(t / life)) * timing.art.debrisSize)
      obj.updateMatrix()
      batch.setMatrixAt(batch.count++, obj.matrix)
    }
    for (const batch of batches) {
      batch.visible = batch.count > 0
      if (batch.visible) batch.instanceMatrix.needsUpdate = true
    }
  }
}

const washProgram = wgslFn(`
fn chromaWash(coord:vec2f,settings:vec2f)->vec4f {
  let p=coord*2.-vec2f(1.);
  let t=2.5*settings.x;
  let r=length(p);
  let drift=vec2f(.13,-.21)*t;
  let n=grain(p*4.6+drift)*.66+grain(p*12.5-drift)*.34-.5;
  let phase=atan2(p.y,p.x+.00001)*6.+r*4.+t;
  let lobe=.5+.5*cos(phase+n*1.4);
  let d=r*(1.13-.23*lobe)+.04*abs(sin(phase*1.5))-n*.24;
  let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
  let pool=1.-smoothstep(.34,.75,d);
  let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze=max(0.,mix(r,d,.27));
  let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let mask=falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n);
  let c=mix(vec3f(.086,.005,.012),vec3f(.38,.025,.003),saturate(.24+.21*lip+.12*vein+.13*n));
  return vec4f(c,1.)*(mask*settings.y*.385);
}
fn grainHash(p:vec2f)->f32 {
  var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
  a+=vec3f(dot(a,a.yzx+vec3f(19.19)));
  return fract((a.x+a.y)*a.z);
}
fn grain(p:vec2f)->f32 {
  let i=floor(p);let x=fract(p);
  let f=x*x*(vec2f(3.)-2.*x);
  return mix(mix(grainHash(i),grainHash(i+vec2f(1.,0.)),f.x),
             mix(grainHash(i+vec2f(0.,1.)),grainHash(i+vec2f(1.)),f.x),f.y);
}`)

function wash(root: T.Object3D, timing: Timeline): Draw {
  const quad = new T.PlaneGeometry(2, 2)
  const floorControl = uniform(new T.Vector2()),
    airControl = uniform(new T.Vector2())
  const ground = mesh(root, 'Magma wash', 2905, quad, surface(washProgram(uv(), floorControl)))
  const air = mesh(root, 'Heat haze', 2905, quad, surface(washProgram(uv(), airControl)))
  ground.layers.set(2)
  air.layers.set(2)
  ground.rotation.x = -Math.PI / 2
  const forward = new T.Vector3(),
    p = new T.Vector3()
  return (f, { t, cast, jet }) => {
    const open = smooth(0, 1.7, cast),
      tail = 1 - smooth(0.594, 1.35, jet)
    const enter = smooth(0, 0.19, t)
    ground.visible = enter * tail > 0.005
    air.visible = open * tail > 0.005
    if (ground.visible) {
      const point = cast < 0 ? (f.marks.point ?? f.aim) : timing.target
      ground.position.copy(point).sub(timing.target).y += 0.1
      ground.scale.setScalar(24 * (1.43 + 0.26 * open))
      floorControl.value.set(t, enter * tail * (0.69 + 0.21 * open))
    }
    if (air.visible) {
      const camera = f.camera
      camera.getWorldDirection(forward)
      p.copy(timing.target).sub(camera.position).y += 12
      const d = p.dot(forward)
      const k = sat((d * Math.tan(camera.fov * RAD * 0.5) * 1.16) / (24 * 1.36 * 0.99))
      air.position.set(0, 12, 0).addScaledVector(forward, 0.08 * 24 * 1.36 * 0.99 * k)
      air.quaternion.copy(camera.quaternion)
      air.scale.set(24 * 1.47 * 1.12 * k, 24 * 1.36 * 0.99 * k, 1)
      airControl.value.set(t, 0.83 * open * tail * smooth(0.09, 0.48, k))
      air.visible = k > 0.09
    }
  }
}

export function impact(root: T.Object3D, timing: Timeline, bed: Stamp): Draw {
  const debris = stones(root, timing),
    front = dust(root, timing, bed),
    tint = wash(root, timing)
  return (f, time) => {
    tint(f, time)
    front(f, time)
    debris(f, time)
  }
}
