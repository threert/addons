import type * as T from 'three/webgpu'
import { float, instanceIndex, storage, uint, vec3, vec4, wgsl, wgslFn } from 'three/tsl'
import type { Output } from '../../model.ts'
import { fixedColumns, type StatelessLayer } from '../../stateless/plan.ts'
import { authored, range, scalar, shapeCode } from '../lifecycle/launch.ts'
import { pairKernel, randomKernel } from '../pool/analytic.ts'
import { analyticSweepHelpers } from '../pool/sweep.ts'
import type { DrawNodes } from '../pool/output.ts'

// These are model.mix and motion.pick, two different, fixed stream families.
// Split integers survive all NaN canonicalisation on the f32 transport.
const seeds = `
fn statelessBits(parts:vec2f)->u32 { return u32(parts.x)|(u32(parts.y)<<16u); }
fn randomSeed(seed:u32,i:u32)->u32 {
  var s=seed^((i+1u)*0x9e3779b1u);
  s=(s^(s>>16u))*0x7feb352du;
  s=(s^(s>>15u))*0x846ca68bu;
  return s^(s>>16u);
}
fn launchUnit(seed:u32,i:u32)->f32 {return f32(randomSeed(seed,i))*(1./4294967296.);}
fn launchRotate(q:vec4f,v:vec3f)->vec3f {
  let d=2.*cross(q.xyz,v);
  return v+q.w*d+cross(q.xyz,d);
}`

function trajectory(layer: StatelessLayer) {
  const { motion: m, lifetime } = layer.emitter.settings
  // End is the first integration boundary at or following the requested
  // sample. Closed form of the shortened first Euler interval and tail.
  const flight = `
  let first=ax.w;
  let step=${scalar(1 / layer.hz)};
  let full=max(0.,ceil((age-first)*${scalar(layer.hz)}));
  let end=first+step*full;
  let weight=.5*(end*end+first*first+full*step*step)-end*(end-age);
  let world=origin.xyz+basis*((local+velocity*age)*flip)+g.xyz*weight;
  let speed=basis*(velocity*flip)+g.xyz*age;
  let cycle=vec4f(0.);`
  const sweep = `
  let pose=sweepPose(local,velocity,sweepSeeds(seed,motionSeed),ageUs,SWEEP,CYCLE);
  let cycle=vec4f(pose[0].w,pose[1].w,0.,0.);
  let t=cycle.x*cycle.y;
  let world=origin.xyz+basis*(pose[0].xyz*flip)+g.xyz*(.5*t*t);
  let speed=select(basis*(pose[1].xyz*flip)+g.xyz*t,vec3f(0.),cycle.x>=1.);`
  return `
fn statelessFlight(origin:vec4f,ax:vec4f,ay:vec4f,az:vec4f,g:vec4f,seed:u32,now:u32)->mat4x4f {
  let ageUs=now-statelessBits(vec2f(ay.w,az.w));
  let age=f32(ageUs)*1.e-6;
  let life=${range(lifetime, 'launchUnit(seed,0u)')};
  let motionSeed=randomSeed(seed,6u);
  let rate=${range(m.speed, 'launchRandom(motionSeed,4u)')};
  var local=vec3f(0.);
  var velocity=vec3f(0.,0.,rate);
  ${shapeCode(layer.emitter.settings)}
  let basis=mat3x3f(ax.xyz,ay.xyz,az.xyz);
  let flip=vec3f(1.,1.,-1.);
  ${m.sweep ? sweep : flight}
  return mat4x4f(vec4f(world,age),vec4f(speed,life),cycle,vec4f(velocity*flip,0.));
}`
}

function appearance(layer: StatelessLayer) {
  const { startColor: c, startColorSpace, startSize: size, motion: m } = layer.emitter.settings
  const color = (v: readonly number[]) => 'vec4f(' + v.map(scalar).join(',') + ')'
  const rgba = Array.isArray(c)
    ? color(c)
    : color(c.from) + '+(' + color(c.to) + '-' + color(c.from) + ')*launchUnit(seed,4u)'
  const axes = typeof size === 'object' && !Array.isArray(size)
  const sx = range(axes ? size.x : size, 'launchUnit(seed,1u)')
  return `
fn statelessStyle(seed:u32)->mat4x4f {
  let motionSeed=randomSeed(seed,6u);
  let tile=randomSeed(seed,5u);
  let keys=vec4f(vec4u(motionSeed&65535u,motionSeed>>16u,tile&65535u,tile>>16u));
  let size=vec4f(${sx},${axes ? range(size.y, 'launchUnit(seed,2u)') : sx},${axes ? range(size.z, 'launchUnit(seed,3u)') : sx},0.);
  let spin=vec4f(0.,0.,${range(m.startRotation[2], 'launchRandom(motionSeed,7u)')},
    ${range(m.angularVelocity[2], 'launchRandom(motionSeed,10u)')});
  var color=${rgba};
  ${
    startColorSpace === 'srgb'
      ? `let rgb=color.xyz;
  color=vec4f(select(pow((rgb+vec3f(.055))/1.055,vec3f(2.4)),rgb/12.92,rgb<=vec3f(.04045)),color.w);`
      : ''
  }
  return mat4x4f(color,size,keys,spin);
}`
}

const column = wgslFn<T.Node[]>('fn statelessColumn(m:mat4x4f,i:u32)->vec4f { return m[i]; }')
function columns(m: T.Node) {
  const value = (m as T.Node<'mat4'>).toVar()
  return [0, 1, 2, 3].map(i => (column(value, uint(i)) as T.Node<'vec4'>).toVar())
}

export function drawNodes(
  layer: StatelessLayer,
  output: Output,
  buffer: T.StorageBufferAttribute,
  clock: T.Node<'uint'>,
  selected?: T.Node<'uint'>,
) {
  const profile = layer.emitter.settings
  const rows = storage(buffer, 'vec4', buffer.count).toReadOnly()
  const ordinal = selected ?? instanceIndex
  const batch = ordinal.div(uint(layer.count)).toVar(),
    index = ordinal.mod(uint(layer.count)).toVar()
  const first = batch.mul(uint(layer.stride)).toVar()
  const row = (i: number) => rows.element(first.add(uint(i))).toVar()
  const [origin, x, y, z, tint, identity, g] = [0, 1, 2, 3, 4, 5, 6].map(row)
  const code = wgsl(
    seeds + randomKernel + pairKernel + (profile.motion.sweep ? analyticSweepHelpers(profile, layer.hz) : ''),
  )
  const seedFor = wgslFn<T.Node[]>(
    `
fn statelessSeed(keys:vec4f,index:u32)->u32 {
  return randomSeed(statelessBits(keys.xy),statelessBits(keys.zw)+index);
}`,
    [code],
  )
  const seed = (seedFor(identity, index) as T.Node<'uint'>).toVar()
  const sample = wgslFn<T.Node[]>(trajectory(layer), [code])
  const style = wgslFn<T.Node[]>(appearance(layer), [code])
  const [pa, vl, cycle, local] = columns(sample(origin, x, y, z, g, seed, clock))
  const [sprite, size, keys, spin] = columns(style(seed))
  const full =
    output.shape.kind !== 'sprite' ||
    output.rotation ||
    output.hinge ||
    output.offset ||
    output.atlas?.frame === 'random'
  const angular = vec4(full ? local.xy : size.xy.mul(g.w), spin.zw)
  const source = layer.emitter.inputs?.gain
  let gain: T.Node<'float'> = tint.w
  if (!selected && typeof source === 'object' && 'linear' in source) {
    // The envelope is a function of burst age. Moving the clock alone
    // never dirties the launch table.
    const keys = source.linear
    gain = float(keys[0][1])
    for (let i = 1; i < keys.length; i++) {
      const t = pa.w
        .sub(keys[i - 1][0])
        .div(keys[i][0] - keys[i - 1][0])
        .saturate()
      gain = t.mix(gain, float(keys[i][1]))
    }
  }
  const nodes: DrawNodes = {
    position: pa.xyz,
    velocity: vl.xyz,
    age: pa.w,
    lifetime: vl.w,
    time: origin.w.add(pa.w),
    size: float(1),
    normal: vec3(0),
    tint: tint.xyz,
    gain,
    batch,
    index,
    attributes: {},
    inputs: {},
    [authored]: { sprite, style: angular, launch: vec4(g.xyz, local.z) },
    axes: full ? [vec4(x.xyz, size.x), vec4(y.xyz, size.y), vec4(z.xyz, size.z), keys] : undefined,
    cycle: profile.motion.sweep ? cycle : undefined,
  }
  const parameters = new Map<string, T.Node<'vec4'>>()
  for (const [i, key] of layer.parameters.entries()) parameters.set(key, row(fixedColumns + i))
  return { nodes, parameters }
}
