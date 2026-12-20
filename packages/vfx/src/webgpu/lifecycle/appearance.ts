import type * as T from 'three/webgpu'
import { mix, uint, uniform, wgsl, wgslFn } from 'three/tsl'
import type { EmitterProfile } from '../../model.ts'
import { birthPhaseMask, birthPhaseShift } from '../../execution/launch-phase.ts'
import { pairKernel } from '../pool/analytic.ts'
import { sweepEvaluation } from '../pool/sweep.ts'
import { vector } from '../pool/ir.ts'
import { launchPhase, motionColumns, motionGravity } from '../../execution/pool-motion.ts'
import { predictionKernel } from '../pool/travel.ts'
import type { DrawNodes } from '../pool/output.ts'
import { authored } from './launch.ts'

export const visualClock = Symbol('analytic appearance')

const column = wgslFn<T.Node[]>('fn displayColumn(m:mat4x4f,i:u32)->vec4f{return m[i];}')

/** A straight interpolation across a repeat seam cuts through the entire
 * path. Evaluate the authored trajectory at the requested microsecond.
 * Apply its delta in the current socket basis to retain any world offset.
 * The committed row is never advanced or rewritten by a draw. */
function sweepPreview(profile: EmitterProfile, hz: number) {
  const now = uniform(0, 'uint')
  const pose = wgslFn<T.Node[]>(
    `
fn displaySweep(timeUs:u32,tick:u32,flags:u32,timing:vec3f,cycle:vec4f,
    start:vec3f,speed:vec3f,seeds:vec4f,local:vec3f,velocity:vec3f,
    x:vec3f,y:vec3f,z:vec3f)->mat4x4f {
  if(timing.y<=0.){
    return mat4x4f(vec4f(0.,0.,0.,timing.x),vec4f(0.),cycle,vec4f(0.));
  }
  // Reduce before multiplying. Both absolute clocks wrap at 2^32 us.
  let hz=${hz}u;
  let units=(flags&${birthPhaseMask}u)>>${birthPhaseShift}u;
  let born=(tick/hz)*1000000u+((tick%hz)*1000000u+units+hz/2u)/hz;
  let elapsed=timeUs-born;
  let path=sweepPose(start,speed,seeds,elapsed,SWEEP,CYCLE);
  let phase=path[0].w;
  let period=path[1].w;
  let t=phase*period;
  let gravity=${vector(motionGravity(profile.motion))};
  let point=path[0].xyz+gravity*(.5*t*t);
  let next=select(path[1].xyz+gravity*t,vec3f(0.),phase>=1.);
  let basis=mat3x3f(x,y,-z);
  return mat4x4f(vec4f(basis*(point-local),f32(elapsed)*1.e-6),vec4f(basis*(next-velocity),0.),
    vec4f(phase,period,cycle.zw),vec4f(0.));
}`,
    [wgsl(pairKernel + sweepEvaluation(profile))],
  )
  return {
    set(us: number) {
      now.value = us >>> 0
    },
    sample(nodes: DrawNodes, timing: T.Node<'vec3'>): DrawNodes {
      const { tick, start, speed, seeds, position, velocity } = nodes.sweep!
      const [x, y, z] = nodes.axes!
      const m = (
        pose(
          now,
          tick,
          nodes.flags!,
          timing,
          nodes.cycle!,
          start,
          speed,
          seeds,
          position,
          velocity,
          x.xyz,
          y.xyz,
          z.xyz,
        ) as T.Node<'mat4'>
      ).toVar()
      const read = (i: number) => (column(m, uint(i)) as T.Node<'vec4'>).toVar()
      const delta = read(0)
      return {
        ...nodes,
        age: delta.w,
        position: nodes.position.add(delta.xyz),
        velocity: nodes.velocity.add(read(1).xyz),
        cycle: read(2),
      }
    },
  }
}

/** Both position and velocity use the same unfinished interval as the CPU
 * sampler. Position follows the end velocity of semi-implicit Euler. A
 * stretched output uses velocity interpolated between the two endpoints. */
export function createVisualClock(hz: number, profile?: EmitterProfile) {
  const units = uniform(0)
  const sweep = profile?.motion.sweep ? sweepPreview(profile, hz) : undefined
  const kernel = wgsl(predictionKernel(profile, hz))
  const clock = wgslFn<T.Node[]>(
    `
fn drawInterval(age:f32,life:f32,flags:u32,units:f32)->vec3f {
  return visualTime(age,life,flags,units);
}`,
    [kernel],
  )
  const future =
    motionColumns(profile) === 3
      ? wgslFn<T.Node[]>(
          `
fn drawVelocity(v:vec3f,age:f32,life:f32,timing:vec3f,p:vec4f,raw:vec4f,local:vec3f,
                x:vec4f,y:vec4f,z:vec4f)->vec3f {
  return visualVelocity(v,age,life,timing,p,raw,local,x,y,z);
}`,
          [kernel],
        )
      : undefined
  return {
    get phase() {
      return units.value
    },
    // Recompute from the absolute play time on bind, including cache restores.
    // Avoid subtracting large single-precision shader clocks.
    set(time: number) {
      const us = Math.round(time * 1e6)
      units.value = launchPhase(us, hz)
      sweep?.set(us)
    },
    sample(nodes: DrawNodes): DrawNodes {
      const timing = (clock(nodes.age, nodes.lifetime, nodes.flags!, units) as T.Node<'vec3'>).toVar()
      if (sweep) return sweep.sample(nodes, timing)
      const age = timing.x
      if (!profile) return { ...nodes, age }
      const v = nodes.velocity
      const next = future
        ? (
            future(
              v,
              nodes.age,
              nodes.lifetime,
              timing,
              nodes.motion!.position,
              nodes.motion!.raw,
              nodes.motion!.velocity.xyz,
              nodes.axes![0],
              nodes.axes![1],
              nodes.axes![2],
            ) as T.Node<'vec3'>
          ).toVar()
        : v.add(nodes[authored]!.launch.xyz.mul(timing.z))
      const position = nodes.position.add(next.mul(timing.y))
      const velocity = mix(v, next, timing.y.div(timing.z).saturate())
      return { ...nodes, age, position, velocity }
    },
  }
}
