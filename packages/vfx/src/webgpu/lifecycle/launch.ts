import type { EmitterProfile, Span } from '../../model.ts'
import type { PoolPlan } from '../pool/plan.ts'
import { launchPose } from './pose.ts'
import { beginMotion } from '../pool/motion.ts'
import { pairKernel, randomKernel } from '../pool/analytic.ts'
import { launchPhase, noiseOrigin } from '../../execution/pool-motion.ts'

/** Internal adapter between a compiled emitter and a GPU pool. JSON effect
 * authors cannot inject launch code or bypass the profile validator. */
export const authored = Symbol('compiled emitter')
export interface LaunchFrame {
  /** First semantic ordinal of this timeline occurrence, modulo 2^32. */
  readonly ordinal: number
  /** Last completed free-flight batch to reclaim before a replacement. */
  readonly retireThrough?: number
  /** Original timeline occurrence index for authored table lookups. */
  readonly batch?: number
  /** Three columns of the launch-to-world map, including the Z reflection. */
  readonly basis: readonly number[]
  readonly alignNormal?: boolean
  /** Direction of this occurrence when its binding supplies only a point. */
  readonly orientation?: readonly [number, number, number, number]
  /** Scheduler identity and original time, before fixed tick quantization. */
  readonly source?: { readonly id: string; readonly startUs: number }
  /** Target timeline key for a device-generated occurrence. */
  readonly track?: string
}

const reflected = [1, 0, 0, 0, 1, 0, 0, 0, -1]
export function writeLaunch(
  data: Uint32Array,
  f: Float32Array,
  at: number,
  pose: LaunchFrame | undefined,
  plan: PoolPlan,
  tick: number,
) {
  // Authored emitters replace native launch spread with their own shape.
  // Paths use this lane for distribution. Other profiles can supply a
  // complete batch cutoff without growing the per-emission command.
  if (!plan.path) data[at + 17] = pose?.retireThrough ?? 0
  data[at + 18] = pose?.ordinal ?? 0
  if (plan.authoredInputs?.batch) {
    const slot = at + plan.commandWords - (plan.attachment === 'oriented' ? 8 : 4)
    const batch = pose?.batch ?? 0
    data[slot] = batch
    data[slot + 1] = Math.floor(batch / 4294967296)
    data[slot + 2] = data[slot + 3] = 0
  }
  if (plan.attachment === 'oriented') f.set(pose?.orientation ?? [0, 0, 0, 1], at + plan.commandWords - 4)
  const start = pose?.source?.startUs
  const phase = start === undefined ? 0 : launchPhase(start, plan.hz)
  data[at + 19] = phase * 2 + Number(!!pose?.alignNormal)
  const basis = pose?.basis ?? reflected
  for (let i = 0; i < 3; i++) {
    const n = at + 20 + 4 * i,
      j = 3 * i
    f[n] = basis[j]
    f[n + 1] = basis[j + 1]
    f[n + 2] = basis[j + 2]
    f[n + 3] = Math.hypot(basis[j], basis[j + 1], basis[j + 2])
  }
  const noise = plan.profile?.motion.noise
  if (noise) {
    // Full poses store their unscaled sizes separately. The two compact
    // sprite scale words can instead carry the initial lattice translation.
    const [cell, offset] = noiseOrigin(start === undefined ? tick / plan.hz : start / 1e6, noise.scroll)
    f[at + 23] = cell
    f[at + 27] = offset
  }
}

function scalar(x: number) {
  const n = Math.fround(x)
  if (!Number.isFinite(n)) throw RangeError('Nonfinite launch constant')
  return '(' + n + 'f)'
}
const v3 = (v: readonly number[]) => 'vec3f(' + v.map(scalar).join(',') + ')'
function range(v: Span | readonly [number, number], u: string) {
  if (typeof v === 'number') return scalar(v)
  return v[0] === v[1]
    ? scalar(v[0])
    : '(' + scalar(v[0]) + '+(' + scalar(v[1]) + '-' + scalar(v[0]) + ')*' + u + ')'
}
function quat(q: readonly number[]) {
  const n = Math.hypot(...q)
  return 'vec4f(' + q.map(x => scalar(x / n)).join(',') + ')'
}
function euler([x, y, z]: readonly number[]) {
  const sx = Math.sin(0.5 * x),
    sy = Math.sin(0.5 * y),
    sz = Math.sin(0.5 * z)
  const cx = Math.cos(0.5 * x),
    cy = Math.cos(0.5 * y),
    cz = Math.cos(0.5 * z)
  return quat([
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ])
}

// Motion and appearance have independent, permanent streams in motion.ts
// and model.ts. A different output must not reshuffle an existing launch.
export function launchHelpers(plan: PoolPlan) {
  if (!plan.profile) return ''
  const { shape, sweep, velocity } = plan.profile.motion
  const needsPair = sweep || velocity || (shape.kind !== 'box' && shape.kind !== 'point')
  return `
${needsPair ? pairKernel : ''}
${randomKernel}
fn wakeUnit(seed:u32,channel:u32)->f32 {
  return f32(launchBits(seed,channel)>>20u)*(1./4096.);
}
fn launchUnit(seed:u32,channel:u32)->f32 {
  return f32(randomSeed(seed,channel))*(1./4294967296.);
}
fn launchTile(bits:u32,count:u32)->u32 {
  let low=((bits&65535u)*count)>>16u;
  return (((bits>>16u)*count)+low)>>16u;
}
fn launchRotate(q:vec4f,v:vec3f)->vec3f {
  let d=2.*cross(q.xyz,v);
  return v+q.w*d+cross(q.xyz,d);
}
fn launchDirection(normal:vec3f)->vec4f {
  let n=normal*vec3f(1.,1.,-1.);
  let q=vec4f(-n.y,n.x,0.,1.+n.z);
  if(dot(q,q)<1.e-12){return vec4f(0.,1.,0.,0.);}
  return normalize(q);
}`
}

function shapeCode(profile: EmitterProfile) {
  const s = profile.motion.shape
  if (s.kind === 'point') return ''
  const wake = s.kind === 'sphere' && profile.motion.sweep?.kind === 'wake'
  const random = wake ? 'wakeUnit' : 'launchRandom'
  let shape = ''
  if (s.kind === 'box') {
    shape = 'local=vec3f(u,r,launchRandom(motionSeed,3u))-vec3f(.5);'
  } else {
    const inner = 1 - s.thickness
    shape = `
    let angle=u*${scalar(s.kind === 'sphere' ? 2 * Math.PI : s.arc)};
    let circle=residentPair(angle);`
    if (s.kind === 'sphere') {
      shape += `
    let z=2.*r-1.;
    let ray=vec3f(circle*sqrt(max(0.,1.-z*z)),z)${wake ? '.xzy' : ''};
    let volume=${random}(motionSeed,3u);
    let radius=${scalar(s.radius)}*${
      wake
        ? `(${scalar(inner)}+volume*${scalar(s.thickness)})`
        : `pow(volume+(1.-volume)*${scalar(inner ** 3)},1./3.)`
    };
    local=ray*radius;
    velocity=ray*rate;`
    } else if (s.kind === 'circle') {
      shape += `
    let radius=${scalar(s.radius)}*sqrt(r+(1.-r)*${scalar(inner ** 2)});
    local=vec3f(circle*radius,0.);
    velocity=vec3f(circle*rate,0.);`
    } else {
      shape += `
    let k=sqrt(1.-r*${scalar(Math.min(0.999, 1 - inner ** 2))});
    let tilt=k*${scalar(Math.tan(s.angle))};
    let axial=rate/sqrt(1.+tilt*tilt);
    local=vec3f(circle*(k*${scalar(s.radius)}),0.);
    velocity=vec3f(circle*(axial*tilt),axial);`
    }
  }
  return `
    let u=${random}(motionSeed,1u);
    let r=${random}(motionSeed,2u);
    ${shape}
    let orientation=${euler(s.angles)};
    local=launchRotate(orientation,local*${v3(s.scale)})+${v3(s.offset)};
    velocity=launchRotate(orientation,velocity);`
}

/** Only checked numeric literals become shader text. The pose, event seed,
 * origin and live values stay per-burst inputs, independently of capacity. */
export function launchCode(plan: PoolPlan) {
  const profile = plan.profile
  if (!profile) return ''
  const { startColor: c, startSize: size, motion: m } = profile
  const color = (v: readonly number[]) => 'vec4f(' + v.map(scalar).join(',') + ')'
  const rgba = Array.isArray(c)
    ? color(c)
    : color(c.from) + '+(' + color(c.to) + '-' + color(c.from) + ')*launchUnit(seed,4u)'
  const axes = typeof size === 'object' && !Array.isArray(size)
  const sx = range(axes ? size.x : size, 'launchUnit(seed,1u)')
  const sy = axes ? range(size.y, 'launchUnit(seed,2u)') : sx
  const atlas = profile.output.atlas
  const frame =
    atlas?.frame === 'random'
      ? 'f32(launchTile(randomSeed(seed,5u),' + atlas.columns * atlas.rows + 'u))'
      : scalar(atlas?.frame ?? 0)
  return `
  {
    let motionSeed=randomSeed(seed,6u);
    let rate=${range(m.speed, 'launchRandom(motionSeed,4u)')};
    var local=vec3f(0.);
    var velocity=vec3f(0.,0.,rate);
    ${shapeCode(profile)}
    ${
      (plan.attachment === 'socket' || plan.attachment === 'oriented') && !plan.motionColumns
        ? `
    p.localPosition=vec4f(local,0.);
    p.localVelocity=vec4f(velocity,0.);`
        : ''
    }
    let q=${quat(m.rotation)};
    let ax=floats(at+5u);
    let ay=floats(at+6u);
    let az=floats(at+7u);
    let basis=${plan.spawn && plan.spawn.align !== false ? 'skinTurn*' : ''}mat3x3f(ax.xyz,ay.xyz,az.xyz);
    var direction=vec4f(0.,0.,0.,1.);
    if((words[at+4u].w&1u)!=0u){direction=launchDirection(eventNormal);}
    p.pa=vec4f(start.xyz+basis*launchRotate(direction,launchRotate(q,local)+${v3(m.position)}),0.);
    p.vl=vec4f(speed.xyz+basis*launchRotate(direction,launchRotate(q,velocity)),life);
    p.launch=vec4f(basis*launchRotate(direction,${v3(m.gravity)}),${frame});
    p.sprite=${rgba};
    ${
      profile.startColorSpace === 'srgb'
        ? `
    let rgb=p.sprite.xyz;
    p.sprite=vec4f(select(pow((rgb+vec3f(.055))/1.055,vec3f(2.4)),rgb/12.92,rgb<=vec3f(.04045)),p.sprite.w);`
        : ''
    }
    p.style=vec4f(ax.w*${sx},ay.w*${sy},
      ${range(m.startRotation[2], 'launchRandom(motionSeed,7u)')},
      ${range(m.angularVelocity[2], 'launchRandom(motionSeed,10u)')});
    ${plan.poseColumns ? launchPose(profile, sx, sy, axes ? range(size.z, 'launchUnit(seed,3u)') : sx) : ''}
    ${beginMotion(plan)}
  }`
}

// Share checked literals and shape sampling with the stateless vertex path.
export { shapeCode, range, scalar }
