import * as T from 'three/webgpu'
import { attribute, texture, uniform, uv, wgslFn } from 'three/tsl'
import { cards } from './particles.ts'
import { curve, random, sat, surface, TAU, type Draw, type Timeline, type Maps } from './core.ts'

// FX_Break_Drone. The two final layers (cross and star) deliberately use
// Always depth, as in M_FX_World_KillCross and M_FX_World_KillStar.
const programme = wgslFn(`
fn reactor(
  coord:vec2f,data:vec4f,layer:f32,clock:f32,
  spark:texture_2d<f32>,star:texture_2d<f32>,glow:texture_2d<f32>,ring:texture_2d<f32>,
  cloud:texture_2d<f32>,ridge:texture_2d<f32>,soft:texture_2d<f32>,smoke:texture_2d<f32>,
  cell:texture_2d<f32>,sam:sampler,rep:sampler
)->vec4f {
  let hot=vec3f(1.,.93,.8);
  let orange=vec3f(1.,.42,.08);
  let cyan=vec3f(.3,.72,1.);
  let ice=vec3f(.86,.96,1.);
  let life=data.x;
  var gain=data.y;
  var ink=orange;
  var core=hot;
  var ramp=vec2f(.2,.8);
  var alpha=0.;
  var mask=1.;
  var v=0.;
  var edge=vec3f(0.);
  switch i32(layer+.5) {
    case 0: {
      v=textureSampleLevel(spark,sam,coord,0.).r;
    }
    case 1: {
      v=textureSampleLevel(star,sam,coord,0.).r;
      ramp=vec2f(.05,.6);
    }
    case 2: {
      v=textureSampleLevel(glow,sam,coord,0.).r;
      ink=hot;
    }
    case 3: {
      v=pow(textureSampleLevel(cloud,rep,coord*.7-vec2f(0.,.5*clock),0.).r,1.8)*1.6;
      let burn=textureSampleLevel(cell,rep,coord*1.2-vec2f(0.,.4*clock),0.).r;
      let cut=burn-life;
      mask=textureSampleLevel(soft,sam,coord,0.).r*smoothstep(-.12,.12,cut);
      edge=orange*(2.-2.*smoothstep(.0,.1,cut));
      ramp=vec2f(.3,.9);
    }
    case 4: {
      v=pow(textureSampleLevel(ridge,rep,coord,0.).r,1.6)*2.2;
      mask=textureSampleLevel(soft,sam,coord,0.).r;
      ink=cyan; core=ice; ramp=vec2f(.35,.95);
    }
    case 5: {
      let sheet=min(3.,floor(life*4.));
      let sc=(coord+vec2f(sheet%2.,floor(sheet/2.)))*.5;
      v=pow(textureSampleLevel(smoke,sam,sc,0.).r,1.4);
      let fog=textureSampleLevel(cloud,rep,1.3*sc+clock*vec2f(.05,.1),0.).r;
      mask=smoothstep(-.25,.25,fog-life);
      ink=vec3f(.02,.02,.03); core=vec3f(.10,.11,.13); ramp=vec2f(0.,1.);
      alpha=1.;
    }
    default: {
      v=textureSampleLevel(ring,sam,coord,0.).r;
      let cut=textureSampleLevel(cloud,rep,2.*coord,0.).r-data.z;
      mask=smoothstep(-.15,.15,cut);
      ink=cyan; core=ice; ramp=vec2f(.1,.7);
      edge=cyan*(2.-2.*smoothstep(0.,.1,cut));
    }
  }
  let colour=mix(ink,core,smoothstep(ramp.x,ramp.y,v))*gain+edge;
  let opacity=mask*saturate(v)*data.w;
  return vec4f(colour*opacity,alpha*opacity);
}`)

const ringSize = curve(0, 0.1, 0.35, 0.75, 1, 1)
const dissolve = curve(0, 0, 0.4, 0.1, 1, 0.95)
const crossSize = curve(0, 0.35, 0.25, 1, 1, 1.15)
const starSize = curve(0, 0.3, 0.2, 1, 1, 0.4)
const flashSize = curve(0, 0.3, 0.25, 1, 1, 0.6)

export function drones(root: T.Object3D, maps: Maps, timing: Timeline): Draw {
  const hits = timing.kills
  if (!hits.length) return () => {}
  const clock = uniform(0)
  const spark = texture(maps.Spark),
    cloud = texture(maps.NoiseCloud)
  const shader = programme(
    uv(),
    attribute('particleTint', 'vec4'),
    attribute('particlePhase', 'float'),
    clock,
    spark,
    texture(maps.Flare),
    texture(maps.Glow),
    texture(maps.ShockRing),
    cloud,
    texture(maps.NoiseRidge),
    texture(maps.GlowSoft),
    texture(maps.Smoke),
    texture(maps.NoiseCell),
    spark,
    cloud,
  )
  const burst = cards(root, 'Reactor fragments', 100 * hits.length, 3104, surface(shader), true)
  const ink = surface(shader)
  ink.depthTest = false
  const kill = cards(root, 'Kill cross', 5 * hits.length, 3310, ink, true)

  const plates = new T.InstancedMesh(
    new T.BoxGeometry(0.5, 0.12, 0.35),
    new T.MeshBasicMaterial({ color: new T.Color(0.025, 0.033, 0.044) }),
    16 * hits.length,
  )
  plates.name = 'Explosion / Drone plates'
  plates.frustumCulled = false
  plates.instanceMatrix.setUsage(T.DynamicDrawUsage)
  root.add(plates)
  const rnd = random(10478)
  const range = (a: number, b: number) => a + rnd() * (b - a)
  const parts = hits.map(hit => {
    function cloud(
      count: number,
      kind: number,
      start: number,
      l0: number,
      l1: number,
      w0: number,
      w1: number,
      speed0: number,
      speed1: number,
      radius: number,
      drag: number,
      gravity: number,
      spin: number,
    ) {
      return Array.from({ length: count }, () => {
        const angle = rnd() * TAU,
          y = rnd() * 2 - 1,
          r = Math.sqrt(1 - y * y)
        const v = new T.Vector3(r * Math.sin(angle), y, r * Math.cos(angle))
        const p = v
          .clone()
          .multiplyScalar(radius * Math.cbrt(rnd()) * hit.scale)
          .add(hit.point)
        v.multiplyScalar(range(speed0, speed1) * hit.scale)
        return {
          kind,
          start,
          drag,
          p,
          v,
          fall: 9.8 * gravity,
          life: range(l0, l1),
          w: hit.scale * range(w0, w1),
          angle: TAU * rnd(),
          spin: (range(-spin, spin) * Math.PI) / 180,
        }
      })
    }
    return [
      ...cloud(8, 5, 0, 1, 1.8, 2.2, 3.6, 0.8, 3, 0.8, 1.5, 0, 25),
      ...cloud(7, 3, 0, 0.3, 0.55, 1.6, 2.8, 0.5, 3, 0.5, 0, 0, 0),
      ...cloud(3, 4, 0, 0.07, 0.13, 2.2, 3.4, 0, 0, 0, 0, 0, 0),
      ...cloud(3, 4, 0.08, 0.07, 0.13, 2.2, 3.4, 0, 0, 0, 0, 0, 0),
      ...cloud(40, 0, 0, 0.3, 0.8, 0.05, 0.12, 8, 22, 0.3, 2, 0.8, 0),
      ...cloud(34, 0, 0, 0.25, 0.5, 0.07, 0.16, 22, 46, 0.3, 3, 0, 0),
      ...cloud(16, -1, 0, 1, 1.9, 1, 1, 5, 15, 0.6, 0.3, 1.3, 420),
    ]
  })
  const p = new T.Vector3(),
    v = new T.Vector3(),
    m = new T.Matrix4()
  const rot = new T.Quaternion(),
    euler = new T.Euler(),
    size = new T.Vector3()
  return (f, t) => {
    burst.reset(f.camera)
    kill.reset(f.camera)
    clock.value = t.game
    let used = 0
    for (let i = 0; i < hits.length; i++) {
      const { point, scale, time } = hits[i]
      const age = t.t - time
      if (age < 0 || age >= 1.91) continue
      for (const part of parts[i]) {
        const { kind, life, w, drag, fall } = part
        const dt = age - part.start
        if (dt < 0 || dt >= life) continue
        const u = dt / life
        const vel = Math.exp(-drag * dt)
        const a = part.angle + part.spin * dt
        p.copy(part.p).addScaledVector(part.v, drag > 0 ? (1 - vel) / drag : dt)
        p.y -= 0.5 * fall * dt * dt
        if (kind === -1) {
          rot.setFromEuler(euler.set(0.415 * a, a, part.angle))
          m.compose(p, rot, size.setScalar(w * sat((1 - u) * 4)))
          plates.setMatrixAt(used++, m)
        } else if (kind === 0) {
          v.copy(part.v).multiplyScalar(vel)
          v.y -= fall * dt
          const vx = v.dot(burst.right),
            vy = v.dot(burst.up)
          const length = drag === 2 ? w * 2.5 + 0.05 * Math.hypot(vx, vy) : w * 5 + 0.06 * Math.hypot(vx, vy)
          burst.push(p, length, w, Math.atan2(vy, vx), sat((1 - u) / 0.4), u, 4, 0, kind)
        } else {
          const s = w * (kind === 3 ? 0.5 + 0.8 * u : kind === 5 ? 0.5 + 1.1 * u : 1)
          const alpha =
            kind === 3
              ? (1 - 0.1 * sat(u / 0.2)) * sat((1 - u) / 0.8)
              : kind === 5
                ? 0.6 * sat(u / 0.1) * sat((1 - u) / 0.9)
                : sat((1 - u) / 0.3)
          burst.push(p, s, s, a, alpha, u, kind === 3 ? 2.6 : kind === 4 ? 3 : 1, 0, kind)
        }
      }
      if (age < 0.4) {
        const u = age / 0.4,
          w = 8 * scale * ringSize(u)
        burst.push(point, w, w, 0, (1 - 0.2 * sat(u / 0.6)) * sat((1 - u) / 0.4), u, 3, dissolve(u), 6)
      }
      if (age < 0.14) {
        const u = age / 0.14,
          w = scale * 4.5 * flashSize(u)
        burst.push(point, w, w, 0, (1 - 0.2 * sat(u / 0.4)) * sat((1 - u) / 0.6), u, 2.6, 0, 2)
        if (age < 0.09) burst.push(point, scale * 7, scale * 7, 0, 1 - age / 0.09, u, 2.6, 0, 2)
      }
      if (age < 0.2) {
        const u = age / 0.2
        const width = 0.5 * scale * (1 - 0.95 * u),
          length = 13 * scale * crossSize(u)
        for (const tilt of [-0.82, -0.75, 0.746, 0.81])
          kill.push(point, width, length, tilt, sat(2 - 2 * u), u, 6, 0, 0)
      }
      if (age < 0.22) {
        const u = age / 0.22,
          w = scale * 9 * starSize(u)
        kill.push(point, w, w, 0, (1 - 0.2 * sat(u / 0.4)) * sat((1 - u) / 0.6), u, 4.5, 0, 1)
      }
    }
    burst.finish()
    kill.finish()
    plates.visible = used > 0
    plates.count = used
    if (used) plates.instanceMatrix.needsUpdate = true
  }
}
