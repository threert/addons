export const frameStep = Symbol('submitted frame')
export interface FrameStep {
  readonly eventStopUs?: number
  /** Absolute play time for this segment before fixed-step clock rounding. */
  readonly time: number
  /** Full host delta on the final submission, null on intermediate segments. */
  readonly delta: number | null
}

/** Frame clocks are pairs of whole seconds and residual microseconds. The
 * birth and the last committed update move with the particle through the
 * stable scatter, even if the host frame is split by launches and events. */
export function writeClock(data: Uint32Array, at: number, us: number) {
  // Field lifetimes may extend beyond the end of the pool's u32 tick clock.
  const value = Math.min(0xffffffff * 1e6 + 999999, us)
  data[at] = Math.floor(value / 1e6)
  data[at + 1] = value % 1e6
}

export const frameClock = `
fn frameStamp()->vec2u {return words[words[2].x-1u].zw;}
fn beforeClock(a:vec2u,b:vec2u)->bool {
  return a.x<b.x || (a.x==b.x && a.y<b.y);
}
fn elapsedTime(a:vec2u,b:vec2u)->f32 {
  if(beforeClock(a,b)){return 0.;}
  let borrow=u32(a.y<b.y);
  return f32(a.x-b.x-borrow)+f32(a.y+borrow*1000000u-b.y)*1.e-6;
}
fn frameTime()->f32 {return elapsedTime(frameStamp(),vec2u(0u));}
fn frameFieldTime(stamp:u32)->vec2u {
  let rate=u32(HZ);
  let us=((stamp%rate)*1000000u+rate/2u)/rate;
  return vec2u(stamp/rate,us);
}`

export function frameUpdate(update: string) {
  return `
  if(floats(words[2].x-1u).x>0.){
    let current=frameStamp();
    let dt=elapsedTime(current,p.frameClock.zw);
    if(dt>0.){
      let stamp=words[0].x;
      let now=frameTime();
      ${update}
      p.frameClock=vec4u(p.frameClock.xy,current);
    }
  }`
}
