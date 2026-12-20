import * as T from 'three/webgpu'
import { instanceIndex, storage, uint, uniform, texture, wgsl, wgslFn } from 'three/tsl'
import { large, xSize, type EmitterProfile } from '../../../model.ts'
import { supportsState, usesSizeCurve } from '../../../execution/state.ts'
import { curveTable, functions, type CurveTable } from '../../curves.ts'
import { StateClock } from './clock.ts'

export { supportsState }

// Two vec4s per logical particle. The first pair of columns is the new
// checkpoint, the second pair is the pose for this frame's shared draw.
// Each invocation exclusively owns its index. No ping-pong or GPU readback.
const sizeAt = wgsl(
  `
fn residentSize(keys:texture_2d<f32>,row:u32,life:f32,clock:vec4f,k:u32)->f32{
  if(k==0u){return 1.;}
  let t=clock.x+f32(k-1u)*clock.y;
  // Squared diameter controls the cross-section, even for Hermite overshoot.
  return abs(lifetimeValue(keys,i32(row),t/life));
}`,
  [functions],
)

function integrator(animated: boolean) {
  const size = (k: string) => (animated ? `residentSize(keys,row,life,clock,${k})` : 'clock.w')
  return wgslFn<T.Node[]>(
    `
fn residentIntegrate(
  initialP:vec3f,initialV:vec3f,diameter:f32,oldP:vec4f,oldV:vec4f,
  gravity:vec3f,limiter:vec4f,clock:vec4f,ticks:vec2f${animated ? ',keys:texture_2d<f32>,row:u32,life:f32' : ''}
)->mat4x4f {
  let restart=ticks.x<0.;
  var p=select(oldP.xyz,initialP,restart);
  var v=select(oldV.xyz,initialV,restart);
  let first=clock.x;
  let step=clock.y;
  let blend=clock.z;
  let last=u32(ticks.y);
  for(var k=u32(max(0.,ticks.x));k<last;k++){
    let dt=select(step,first,k==0u);
    v=residentLimit(v+gravity*dt,dt,limiter,diameter,${size('k')},k);
    p+=v*dt;
  }
  var displayP=p;
  var displayV=v;
  if(blend>0.){
    let dt=select(step,first,last==0u);
    let next=residentLimit(v+gravity*dt,dt,limiter,diameter,${size('last')},last);
    displayP+=next*(dt*blend);
    displayV=mix(v,next,blend);
  }
  return mat4x4f(vec4f(p,ticks.y),vec4f(v,0.),vec4f(displayP,1.),vec4f(displayV,0.));
}
fn residentLimit(v:vec3f,dt:f32,limiter:vec4f,diameter:f32,sizeFactor:f32,k:u32)->vec3f {
  let speed=length(v);
  var drag=limiter.z;
  if(sizeFactor>=0.&&drag>0.){
    let d=select(diameter*sizeFactor,diameter,k==0u);
    drag*=.7853981633974483*d*d;
  }
  if(limiter.w>0.){drag*=speed;}
  var scale=max(0.,1.-drag*dt);
  if(speed>limiter.x&&limiter.y>0.){
    var damp=1.;
    if(limiter.y<1.){damp-=pow(1.-limiter.y,dt*60.);}
    scale*=1.-damp*(1.-limiter.x/speed);
  }
  return v*scale;
}
`,
    animated ? [sizeAt] : [],
  )
}
const constant = integrator(false),
  varying = integrator(true)
const readColumn = wgslFn<T.Node[]>('fn residentStateColumn(value:mat4x4f,i:u32)->vec4f{return value[i];}')

/** One history per (play, burst, seed). The resident pass owns the launch
 * buffers, calls update before a full-burst dispatch and shares sample's pose
 * among outputs. Reset before reusing storage for a different launch. */
export function createState(profile: EmitterProfile, count: number, table?: CurveTable, mainRow = 0) {
  if (!supportsState(profile)) throw TypeError('Unsupported resident motion state')
  if (!Number.isSafeInteger(count) || count < 1 || count > 1 << 20)
    throw RangeError('Invalid resident state capacity')
  const motion = profile.motion,
    l = motion.limit!
  const factor = l.bySize ? (xSize(profile)?.[0][1] ?? 1) : -1
  // The primary output owns the diameter curve even if it is currently
  // hidden. The runtime shares its existing table across all launches.
  const animated = usesSizeCurve(profile)
  const own = animated && !table ? curveTable([profile.output]) : undefined
  const keys = animated ? texture((table ?? own!).image).setSampler(false) : undefined
  const fixedLife = uniform(large(profile.lifetime))
  const gravity = uniform(new T.Vector3(...motion.gravity))
  const limit = uniform(new T.Vector4(l.speed, l.dampen, l.drag, Number(l.bySpeed)))
  const clock = uniform(new T.Vector4()),
    ticks = uniform(new T.Vector2())
  const timeline = new StateClock()
  const buffer = new T.StorageBufferAttribute(2 * count, 4)
  buffer.name = 'VFX | resident particle state'
  const history = storage(buffer, 'vec4', 2 * count)
  let disposed = false
  function assertLive() {
    if (disposed) throw Error('Disposed resident particle state')
  }

  function sample(
    p: T.Node<'vec3'>,
    v: T.Node<'vec3'>,
    size: T.Node<'float'>,
    ordinal: T.Node<'uint'> = instanceIndex,
    life: T.Node<'float'> = fixedLife,
  ) {
    assertLive()
    const index = ordinal.mul(uint(2))
    const oldP = history.element(index),
      oldV = history.element(index.add(uint(1)))
    // Materialize before either store. Lazy expressions would read the new
    // position for the velocity write or advance again for a second output.
    const result = keys
      ? varying(p, v, size, oldP, oldV, gravity, limit, clock, ticks, keys, uint(mainRow + 1), life)
      : constant(p, v, size, oldP, oldV, gravity, limit, clock, ticks)
    const next = (result as T.Node<'mat4'>).toVar()
    const column = (i: number) => readColumn(next, uint(i)) as T.Node<'vec4'>
    oldP.assign(column(0))
    oldV.assign(column(1))
    return { p: column(2).xyz, v: column(3).xyz }
  }
  function update(age: number, birth: number, step: number) {
    assertLive()
    const t = timeline.update(age, birth, step, !!motion.velocity)
    clock.value.set(t.first, t.step, t.blend, factor)
    ticks.value.set(t.reset ? -1 : t.from, t.to)
    return { steps: t.steps, reset: t.reset }
  }
  function reset() {
    assertLive()
    timeline.reset()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    own?.dispose()
    buffer.dispose()
  }
  return { sample, update, reset, dispose, buffer }
}
export type ResidentState = ReturnType<typeof createState>
