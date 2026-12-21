import * as T from 'three/webgpu'
import {
  cameraPosition,
  positionWorld,
  positionView,
  screenCoordinate,
  texture,
  uniform,
  wgslFn,
} from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { curve, mesh, random, sat, sceneDepth, smooth, surface, type Draw, type Timeline } from './core.ts'
import { palmEnergy } from './particles.ts'
import { seams } from './coals.ts'
import type { Footprints } from './terrain.ts'

// Restore the point-light term from Env_GroundFog for the arena's existing
// density maps. The base atmosphere comes from the shared stage materials.
const fogProgram = wgslFn(`
fn combustionFog(
  ws:vec3f, eye:vec3f, pixel:vec2f, eyeDepth:f32, wallDepth:f32, win:vec4f, slice:f32,
  cloud:texture_2d<f32>, distant:texture_2d<f32>, rep:sampler, lamps:mat4x4f, colors:mat4x4f, lift:vec4f, wave:vec3f
) -> vec4f {
  let ray=ws-eye;
  let dir=normalize(ray);
  let dist=wallDepth*length(ray)/max(eyeDepth,1.e-4);
  if(eye.y<0. || abs(dir.y)<1.e-4){return vec4f(0.);}
  let a=-eye.y/dir.y;
  let b=(1.4+2.12*lift.w-eye.y)/dir.y;
  let lo=max(min(a,b),0.);
  let hi=min(min(max(a,b),dist),320.);
  if(hi<=lo){return vec4f(0.);}
  let jitter=fract(52.9829189*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let span=(hi-lo)/64.;
  let across=length(dir.xz)/max(win.w,.001);
  var density=0.;
  var still=0.;
  var sun=0.;
  var bank=0.;
  var center=0.;
  var pressure=0.;
  for(var k=0;k<8;k++) {
    let stepLength=span*(2.*f32(k)+1.);
    let t=lo+span*(f32(k)+jitter)*(f32(k)+jitter);
    let p=eye+dir*t;
    let uv=(vec2f(p.x,-p.z)-win.xy)*win.z;
    let gradient=min(log2(max(stepLength*across,1.)),3.);
    let coord=clamp(uv,vec2f(.019),vec2f(.981));
    let tile=vec2f(5.,2.);
    let i=floor(slice);
    let j=min(i+1.,9.);
    let s=textureSampleLevel(cloud,rep,(coord+vec2f(i%5.,floor(i/5.)))/tile,gradient);
    let e=textureSampleLevel(cloud,rep,(coord+vec2f(j%5.,floor(j/5.)))/tile,gradient);
    let local=mix(s,e,fract(slice));
    let farUV=(vec2f(p.x,-p.z)+vec2f(192.,195.2))*.00244140625;
    let remote=textureSampleLevel(distant,rep,clamp(farUV,vec2f(.005),vec2f(.995)),0.);
    let w=local.b*saturate((.5-max(abs(uv.x-.5),abs(uv.y-.5)))*12.);
    // Strike and Erupt each clear fog for .18 s. Reconstruct the radial
    // outflow, then let density return at ArenaGroundFog's .2/s rate.
    let r=length(p.xz-lift.xy);
    let undisturbed=mix(remote.r*remote.b,local.r,w);
    let oldH=.15+1.25*undisturbed;
    still+=undisturbed*saturate((oldH-p.y)/(.4*oldH))*stepLength;
    let impulse=wave.x*exp(-r*r/(36.*36.))+wave.y*exp(-r*r/(22.5*22.5));
    let d=undisturbed*exp(-impulse);
    let h=.15+1.25*d;
    let rho=d*saturate((h-p.y)/(.4*h))*stepLength;
    density+=rho;
    sun+=rho*mix(remote.g,local.g,w)*(.55+.45*saturate(p.y/h));
    // Mist carried to the edge of the 36 m gust collects just above the
    // water. Only trace through the shallow bank in front of opaque hits.
    let rim=(r-31.)*.112;
    bank+=exp2(-rim*rim)*(.25+.75*d)*saturate((.64+.52*d-p.y)*2.5)*stepLength;
    center+=rho*t;
    let front=(r-31.-4.*lift.z)*.15;
    let high=(p.y-2.45-.31*d+.1*sin(p.x*.43+p.z*.18+lift.z*6.2))*3.25;
    pressure+=exp2(-high*high-front*front)*stepLength*(.52+.48*d);
  }
  let cover=min(.75,1.-exp(-density*.7));
  let point=eye+dir*(center/max(density,.0001));
  var glow=vec3f(0.);
  for(var i=0;i<4;i++) {
    let delta=lamps[i].xyz-point;
    let d=dot(delta,delta);
    let fall=saturate(1.-d*lamps[i].w);
    glow+=colors[i].rgb*(fall*fall/(1.+d)*.35);
  }
  let facing=saturate(dot(dir,normalize(vec3f(lift.x,2.5,lift.y)-eye)));
  let steam=(1.-exp2(-pressure*.31))*pow(facing,23.);
  // The shared stage has already shaded the undisturbed bank. Add only
  // the extra cover of the low mist above the wet reflective floor.
  let hit=eye+dir*dist;
  let radius=length(hit.xz-lift.xy);
  let water=(1.-smoothstep(.01,.16,abs(hit.y)))*smoothstep(17.,24.,radius)*(1.-smoothstep(34.,52.,radius));
  let base=min(.75,1.-exp(-still*saturate(abs(dir.y)*6.+.12)*.7));
  let veil=1.-exp(-.19*bank);
  let alpha=min(.58,saturate((cover-base)/(1.-base))+veil)*water*wave.z;
  let f=saturate(dot(normalize(vec3f(dir.x,.001,dir.z)),normalize(vec3f(0.,185.,-834.4))));
  let haze=vec3f(.0134,.0196,.0245)*2.8+vec3f(.470,.594,.684)*(.14+.4*f*f*f)*sun/max(.0001,density);
  return vec4f(glow*mix(cover,.75,alpha)+vec3f(.82,.192,.071)*steam*lift.w+haze*alpha,alpha);
}`)

function fogVolume(root: T.Object3D, h: Host, timing: Timeline) {
  const maps: Record<string, T.Texture> = {}
  h.scene.traverse(obj => {
    if (!(obj instanceof T.Mesh) || obj.material?.name !== 'ArenaFloor') return
    const node: T.Node | undefined = obj.material.colorNode
    node?.traverse(n => {
      if ('value' in n && n.value instanceof T.Texture && ['fog', 'fogFar'].includes(n.value.name))
        maps[n.value.name] = n.value
    })
  })
  if (!maps.fog || !maps.fogFar) return
  const far = texture(maps.fogFar),
    cloud = texture(maps.fog)
  const { window, slice, lamps, colors } = h.state
  const lift = uniform(new T.Vector4(timing.target.x, timing.target.z, 0, 0))
  const wave = uniform(new T.Vector3())
  const mat = surface(
    fogProgram(
      positionWorld,
      cameraPosition,
      screenCoordinate,
      positionView.z.negate(),
      sceneDepth,
      window,
      slice,
      cloud,
      far,
      cloud,
      lamps,
      colors,
      lift,
      wave,
    ),
    T.BackSide,
  )
  mat.depthTest = false
  const fog = mesh(root, 'Ember light in ground fog', 3092, new T.BoxGeometry(180, 3.6, 180), mat)
  fog.layers.set(2)
  fog.position.set(timing.target.x, 1.8, timing.target.z)
  return { fog, lift, wave }
}

export function lighting(root: T.Object3D, h: Host, timing: Timeline, bed: Footprints['pit']): Draw {
  const fog = fogVolume(root, h, timing)
  const flicker = curve(0, 0.8, 0.5, 1, 1, 0.8)
  const fireCurve = curve(0, 0.6, 0.06, 1, 0.5, 0.8, 0.8, 0.6, 1, 0)
  const jetCurve = curve(0, 0.3, 0.08, 1, 0.7, 0.75, 1, 0)
  const pitCurve = curve(0, 0, 0.15, 1, 1, 0)
  const orange = new T.Color(1, 0.3, 0.04).convertSRGBToLinear()
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: green channel of the fire tint
  const dome = new T.Color(1, 0.434, 0.112).convertSRGBToLinear()
  const jetColour = new T.Color(1, 0.55, 0.19).convertSRGBToLinear()
  const ash = new T.Color(1, 0.39, 0.093).convertSRGBToLinear()
  const reactor = new T.Color(1, 0.8, 0.6).convertSRGBToLinear()
  const arc = curve(0, 0.3, 0.08, 1, 1, 0)
  const vent = new T.Color(1, 0.388, 0.072).convertSRGBToLinear()
  const p = timing.target
  const pos = new T.Vector3()
  const rng = random(53577)
  const mouths = seams
    .map(([x, z], i) => {
      rng()
      rng()
      rng()
      rng()
      const u = rng(),
        v = rng()
      const dx = (x / 512 - 0.5) * 67.2,
        dz = (z / 512 - 0.5) * 67.2
      return { i, u, v, at: new T.Vector3(p.x + dx, 1.29 + bed.height(dx, dz), p.z - dz) }
    })
    .filter(b => b.i % 12 === 0)
  const lamps = h.state.lamps.value.elements
  const colors = h.state.colors.value.elements
  let channel = 0
  function add(point: T.Vector3, radius: number, color: T.Color, power: number) {
    if (power < 0.001 || channel >= 16) return
    point.toArray(lamps, channel)
    lamps[channel + 3] = 1 / (radius * radius)
    colors[channel] = color.r * power
    colors[channel + 1] = color.g * power
    colors[channel + 2] = color.b * power
    channel += 4
  }
  function bounce(rising: boolean, age: number) {
    const len = rising ? 2.05 : 1.6
    if (age < 0 || age >= len) return
    const k = age / len
    const swell = smooth(0, rising ? 0.44 : 0.86, age)
    const amp = rising ? 1.9 : 1.1
    const y = rising ? 4.8 + 6.4 * swell : 4.1 + 5.5 * swell
    const x = amp * Math.sin(age * 5.3),
      z = -amp * Math.cos(age * 4.6)
    const yaw = rising ? timing.rotations.plume : timing.rotations.dome
    pos.set(x, y, z).applyAxisAngle(T.Object3D.DEFAULT_UP, yaw).add(p)
    const power =
      (rising ? 508 * jetCurve(k) : 435 * fireCurve(k)) *
      (1 + 0.146 * Math.sin(17.4 * age) + 0.082 * Math.sin(26.1 * age))
    add(pos, rising ? 74 : 88, rising ? jetColour : dome, power)
  }
  return (f, time) => {
    channel = 0
    const { cast, fire, jet, pit } = time
    if (cast >= 0 && fire < 0.25) {
      pos.copy(f.bones.RightHand ?? f.hero).y += 0.12
      add(pos, 5, orange, (1.8 + 4.35 * palmEnergy(time)) * flicker(cast % 1) * sat(1 - fire / 0.25))
    }
    bounce(false, fire)
    bounce(true, jet)
    for (const hit of timing.kills) {
      const u = (time.t - hit.time) / 0.45
      if (u >= 0 && u < 1) add(pos.copy(p).add(hit.point), 26, reactor, 30 * arc(u))
    }
    if (pit >= 0 && pit < 9) {
      add(pos.copy(p).setY(p.y + 3), 36, ash, 79 * pitCurve(pit / 9))
      for (const { at, u, v } of mouths) {
        const heat = smooth(0.79, 1.68, pit - 0.47 * u) * (1 - smooth(3.73, 7.21, pit - 2.61 * v))
        add(
          at,
          8.6,
          vent,
          heat * (10.3 + 3.6 * Math.sin(pit * 12.1 + v * 31) + 2.2 * Math.sin(pit * 17.37 + u * 12)),
        )
      }
    }
    // Enable the stage's point lighting on Nyx, including the ignition hand.
    h.state.charge.value = channel > 0 ? 0.0001 : 0
    if (fog) {
      const residual = smooth(0.4, 1.6, jet) * (1 - smooth(7.2, 9.1, pit))
      fog.fog.visible = (channel > 0 && fire >= 0) || residual > 0.001
      fog.lift.value.z = sat(fire / 1.35)
      fog.lift.value.w = smooth(0.035, 0.116, fire) * (1 - smooth(0.62, 1.52, fire))
      const impulse = (age: number) =>
        Math.min(0.18, Math.max(0, age)) * 1.6 * Math.exp(-0.2 * Math.max(0, age - 0.18))
      fog.wave.value.set(0.5 * impulse(pit), 0.48 * impulse(jet), residual)
    }
  }
}
