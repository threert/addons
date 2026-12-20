import type { PoolPlan } from './plan.ts'
import type { EmitterProfile } from '../../model.ts'
import { sweepKernel } from './analytic.ts'
import { number as f } from './ir.ts'
import { wakeHelper } from './history.ts'

/** Analytic motion with no tick-dependent consumers needs only the final
 * sample of the submission. Keep every integration tick for event streams,
 * contacts, forces, fixed data updates and independent path evaluation. */
export function directSweep(plan: PoolPlan) {
  return (
    !!plan.profile?.motion.sweep &&
    !plan.ops.length &&
    !plan.emitter.update.length &&
    !plan.eventCapacity &&
    !plan.provenance &&
    !plan.channels &&
    !plan.path &&
    !plan.spawn &&
    !plan.contact &&
    !plan.captured &&
    !plan.depth &&
    !plan.sdf
  )
}

// The top product word gives floor(random * period) exactly. Converting the
// random bits to f32 first can change which side of a cycle seam we sample.
const high = `
fn upperProduct(a:u32,b:u32)->u32 {
  let lo=a&65535u; let hi=a>>16u;
  let x=b&65535u; let y=b>>16u;
  let mid=hi*x+((lo*x)>>16u);
  return hi*y+(mid>>16u)+((lo*y+(mid&65535u))>>16u);
}`

function periodSeed(range: readonly [number, number], bits: string) {
  const [lo, hi] = range
  if (lo === hi) return `let period=${f(Math.max(1, Math.round(lo * 1e6)))};`
  const base = lo * 1e6,
    span = (hi - lo) * 1e6
  const a = Math.floor(base),
    b = Math.floor(span)
  return `
  let randomBits=${bits};
  let whole=${a}u+upperProduct(randomBits,${b}u);
  let fractPart=${f(base - a)}+(f32(randomBits*${b}u)+f32(randomBits)*${f(span - b)})*(1./4294967296.);
  let period=max(1.,f32(whole+u32(floor(fractPart+.5))));`
}

export function sweepHelpers(plan: PoolPlan) {
  const profile = plan.profile!
  return analyticSweepHelpers(
    profile,
    plan.hz,
    profile.motion.sweep!.kind === 'wake' && !plan.path ? wakeHelper(plan) : '',
  )
}

/** Per-particle seeds are already stored in an active pool. Drawing a
 * fractional sample only needs the analytic pose and the same constants. */
export function sweepEvaluation(profile: EmitterProfile) {
  const s = profile.motion.sweep!
  const settings =
    s.kind === 'stream'
      ? [0, s.turns * 2 * Math.PI, s.expand, s.length]
      : s.kind === 'converge'
        ? [1, s.turns * 2 * Math.PI, s.power, 0]
        : s.kind === 'burst'
          ? [2, 0, s.drag, 0]
          : [3, 0, 0, 0]
  return `
${sweepKernel}
const SWEEP=vec4f(${settings.map(f).join(',')});
const CYCLE=vec2f(${f(Number(!!s.cycle?.repeat))},${f(s.wobble)});`
}

/** Shared microsecond cycle, random phase and pose for compute and vertex evaluation. */
export function analyticSweepHelpers(profile: EmitterProfile, hz: number, history = '') {
  const s = profile.motion.sweep!
  const wake = s.kind === 'wake'
  const period =
    s.cycle?.period ??
    (typeof profile.lifetime === 'number'
      ? ([profile.lifetime, profile.lifetime] as const)
      : profile.lifetime)
  const bits = !s.cycle
    ? 'randomSeed(seed,0u)'
    : wake
      ? 'launchBits(motionSeed,27u)&0xfff00000u'
      : 'launchBits(motionSeed,27u)'
  const offset = wake
    ? '(launchBits(motionSeed,3u)&0xfff00000u)*7u+(launchBits(motionSeed,2u)&0xfff00000u)'
    : 'launchBits(motionSeed,28u)'
  return `
${sweepEvaluation(profile)}
${high}
${history}
fn sweepSeeds(seed:u32,motionSeed:u32)->vec4f {
  ${periodSeed(period, bits)}
  let offset=${s.cycle?.repeat ? 'f32(upperProduct(' + offset + ',u32(period)))' : '0.'};
  ${
    wake
      ? `
  let a=(launchBits(motionSeed,2u)>>20u)*4096u+(launchBits(motionSeed,3u)>>20u);
  let b=(launchBits(motionSeed,1u)>>20u)*4096u+(launchBits(motionSeed,27u)>>20u);
  let pair=vec2f(vec2u(a,b))*(1./16777216.);`
      : `
  let pair=vec2f(launchRandom(motionSeed,25u),launchRandom(motionSeed,26u));`
  }
  return vec4f(pair,period,offset);
}
fn sweepClock(ticks:u32,birthUnits:u32)->u32 {
  let rate=${hz}u;
  let full=ticks-1u;
  return (full/rate)*1000000u+((full%rate+1u)*1000000u-birthUnits+rate/2u)/rate;
}`
}
