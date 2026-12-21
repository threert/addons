import * as T from 'three/webgpu'
import {
  cameraPosition,
  positionView,
  positionWorld,
  sampler,
  screenCoordinate,
  texture3D,
  uniform,
  vec3,
} from 'three/tsl'
import { type Path } from '../../stage/frontier/paths.ts'
import { type Cast, code, smooth } from '../../shared/cosmic/common.ts'
import { fluid, type Plume } from './flow.ts'

const lift = code(`
fn liftedAsh(ro:vec3f,rd:vec3f,wall:f32,pixel:vec2f,stage:vec4f,
             air:texture_3d<f32>,sa:sampler,noise:texture_3d<f32>,sn:sampler)->vec4f{
  let size=vec3f(8.96,4.48,8.96);
  let base=vec3f(-4.48,-.22,-4.48);
  let inv=(step(vec3f(0.),rd)*2.-1.)/max(abs(rd),vec3f(1e-6));
  let a=(base-ro)*inv;
  let b=(base+size-ro)*inv;
  let lo=min(a,b);
  let hi=max(a,b);
  let start=max(.01,max(lo.x,max(lo.y,lo.z)));
  let stop=min(wall,min(hi.x,min(hi.y,hi.z)));
  if(stop<=start){discard;}
  let t=stage.x;let seed=stage.y;
  let tile=seed*vec3f(1.,1.37,2.31);
  let drift=vec3f(.23+.14*seed,.52,-.12+.21*seed)*t;
  let blast=1.-exp2(-4.*t);
  let cooling=exp2(-.87*t);
  let bed=ro+rd*wall;
  let basin=(1.-smoothstep(.51,1.43,length(bed.xz)))*(1.-smoothstep(.04,.48,bed.y));
  let opacity=stage.z*smoothstep(.025,.24,t)*(.67+.33*smoothstep(.43,1.27,t))*(1.-.64*basin);
  let lightStep=vec3f(-.19,.31,.15)/size;
  let ds=max(.17,(stop-start)/32.);
  let jitter=fract(52.982*fract(dot(pixel,vec2f(.06711056,.00583715))));
  var sum=vec3f(0.);
  var tr=1.;
  for(var k=0;k<32;k++){
    let dist=start+(f32(k)+jitter)*ds;
    if(dist>=stop||tr<=.055){break;}
    let p=ro+rd*dist;
    if(p.y< -.21 || p.y>4.17 || dot(p.xz,p.xz)>19.0969){continue;}
    let uvw=(p-base)/size;
    let cell=textureSampleLevel(air,sa,uvw,0.);
    if(cell.w<.009){continue;}
    let r=length(p.xz);
    var mask=smoothstep(-.21,.045,p.y)*(1.-smoothstep(2.9,4.17,p.y));
    mask*=(1.-smoothstep(3.28,4.37,r))*(.07+.93*smoothstep(.62,1.54,r));
    mask*=smoothstep(0.,.16,wall-dist)*smoothstep(.04,.58,dist);
    if(mask<.004){continue;}
    let q=p-drift-vec3f(p.x,0.,p.z)*(.56*blast/max(1.,r));
    let billow=textureSampleLevel(noise,sn,q*.081+tile,0.)-.5;
    let flake=textureSampleLevel(noise,sn,q.yzx*.19+tile.zxy+billow.xyz*.039,0.)-.5;
    let offset=(billow.xyz*.26+flake.zxy*.105-cell.xyz*stage.w)/size;
    let mass=textureSampleLevel(air,sa,uvw+offset,0.).w;
    let density=max(0.,mass*(1.+1.03*billow.w+.77*flake.x)-.022-.018*(1.-stage.z));
    let occlusion=textureSampleLevel(air,sa,uvw+offset+lightStep,0.).w;
    let sky=exp2(-2.58*occlusion);
    let ash=mix(vec3f(.008,.014,.026),vec3f(.052,.083,.128),sky)*(.82+.34*saturate(p.y*.72)+.34*billow.g);
    let inward=exp2(-1.36*max(0.,r-1.21)-1.24*max(0.,p.y));
    let fire=inward*(.28+1.17*cooling)*(.66+.77*sky+.59*billow.r);
    let ember=smoothstep(.296,.448,flake.w)*smoothstep(.05,.36,billow.y);
    let colour=ash*1.13+vec3f(.082,.19,.37)*fire+vec3f(1.48,.26,.022)*ember*fire;
    let alpha=1.-exp2(-1.68*density*mask*opacity*ds);
    sum+=tr*alpha*colour;
    tr*=1.-alpha;
  }
  let alpha=1.-tr;
  return vec4f(sum,alpha)*(1.-.31*alpha*alpha);
}
`)

// Resolve the original three-slot priority and retirement policy once, so that
// the next requested instant can reconstruct exactly the same live plumes.
function schedule(paths: Path[]) {
  const events: Plume[] = []
  const slots: Array<Plume | undefined> = [undefined, undefined, undefined]
  let serial = 0
  const byTime = paths.filter(p => p.hit!.surface === 'ground').sort((a, b) => a.hit!.at - b.hit!.at)
  for (const p of byTime) {
    const t = p.hit!.at,
      r = p.radius,
      last = p.number === 15
    if (!last && r < 1.5 && slots.some(x => x && x.end > t)) continue
    const seed = (++serial * 0.618034) % 1
    const life = last ? 4.35 : Math.max(2.4, Math.min(3.65, 1.18 + r))
    let slot = slots.findIndex(x => !x || x.end <= t),
      start = t
    if (slot < 0) {
      const rank = slots.map(x =>
        x!.last ? 10 : x!.radius * (1.1 - 0.75 * smooth(0, x!.life, t - x!.start)),
      )
      const lowest = Math.min(...rank)
      if (!last && r <= lowest) continue
      slot = rank.indexOf(lowest)
      const victim = slots[slot]!
      start = Math.min(victim.end, t + 10 / 60)
      victim.retire = t
      victim.end = start
    }
    const event: Plume = {
      id: events.length,
      last,
      slot,
      seed,
      start,
      end: start + life,
      retire: Infinity,
      life,
      center: p.hit!.point.clone().setY(0),
      radius: r,
    }
    slots[slot] = event
    events.push(event)
  }
  return events
}

export async function mist(cast: Cast, paths: Path[]) {
  const density = cast.host.params.ashDensity ?? 1
  if (!density) return
  const events = schedule(paths)
  const { device, slots, noiseMap } = await fluid(cast, events)
  const unit = new T.BoxGeometry(8.96, 4.48, 8.96).translate(0, 2.02, 0)
  const ray = positionWorld.sub(cameraPosition)
  const flip = vec3(1, 1, -1)
  const noise = texture3D(noiseMap)
  const volumes = slots.map(({ volume, simulate }) => {
    const stage = uniform(new T.Vector4()),
      origin = uniform(new T.Vector4())
    const air = texture3D(volume)
    const ro = cameraPosition.sub(origin.xyz).mul(origin.w).mul(flip)
    const wall = cast.eye.mul(ray.length()).div(positionView.z.negate().max(0.001)).mul(origin.w)
    const mat = cast.material(
      'Starfall | lifted ash',
      lift(
        ro,
        ray.normalize().mul(flip),
        wall,
        screenCoordinate,
        stage,
        air,
        sampler(air),
        noise,
        sampler(noise),
      ),
    )
    mat.depthTest = false
    mat.side = T.BackSide
    const mesh = cast.mesh(unit, mat, 38)
    mesh.frustumCulled = true
    return { mesh, stage, origin, simulate }
  })
  cast.layers.push(({ t }) => {
    for (const v of volumes) v.mesh.visible = false
    let encoder: GPUCommandEncoder | undefined
    for (const p of events) {
      if (t < p.start || t >= p.end) continue
      const age = t - p.start,
        tick = Math.floor((age + 0.00001) * 30)
      if (!tick) continue
      const { mesh, stage, origin, simulate } = volumes[p.slot]
      encoder ??= device.createCommandEncoder()
      simulate(encoder, p.id, tick)
      const fade = smooth(0, 1.15, p.life - age) * smooth(0, 0.16, p.retire + 0.16 - t)
      stage.value.set(age, p.seed, fade * density, Math.max(0, age - tick / 30))
      origin.value.set(p.center.x, p.center.y, p.center.z, 1 / p.radius)
      mesh.position.copy(p.center)
      mesh.scale.setScalar(p.radius)
      mesh.visible = fade > 0
    }
    if (encoder) device.queue.submit([encoder.finish()])
  })
}
