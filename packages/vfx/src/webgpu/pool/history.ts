import { check } from '../../error.ts'
import { historyWords } from '../../execution/pool-motion.ts'
import type { AnchorHistory } from '../../types.ts'
import type { PoolPlan } from './plan.ts'

export const history = Symbol('wake anchor histories')
export interface WakeBatch {
  readonly batch: number
  readonly history: AnchorHistory
}

// One 32-point host anchor history per live burst. It is independent of
// particle count. Store world offsets relative to the current pivot.
export function writeHistory(
  rows: readonly WakeBatch[],
  limit: number,
  data: Uint32Array,
  f: Float32Array,
  at: number,
) {
  check(rows.length <= limit, '/pool/history', 'too many simultaneous wake histories')
  const ordered = rows.slice().sort((a, b) => a.batch - b.batch)
  data[at + 1] = rows.length
  for (const [i, { batch, history }] of ordered.entries()) {
    const { points, step } = history
    const base = at + historyWords * i
    check(
      Number.isInteger(batch) && batch > 0 && batch <= 0xffffffff && (!i || batch !== ordered[i - 1].batch),
      '/pool/history',
      'expected a distinct uint32 batch',
    )
    const rate = Math.fround(1 / step)
    check(
      points.length === 32 && rate > 0 && Number.isFinite(rate),
      '/pool/history',
      'expected a 32-sample anchor history',
    )
    data[base] = batch
    f[base + 2] = rate
    const first = points[0]
    for (let j = 0; j < 32; j++) {
      for (let k = 0; k < 3; k++) {
        const x = points[j][k] - first[k]
        check(Number.isFinite(Math.fround(x)), '/pool/history', 'history exceeds the device coordinate range')
        f[base + 4 + j * 4 + k] = x
      }
    }
  }
  return limit * historyWords
}

export function wakeHelper(plan: PoolPlan) {
  const words = historyWords / 4
  return `
fn wakeOffset(batch:u32,delay:f32)->vec3f {
  let first=words[2].x-${plan.commandCapacity * words + Number(plan.control)}u;
  let count=words[first].y;
  var lo=0u;
  var hi=count;
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    if(words[first+${words}u*mid].x<batch){lo=mid+1u;}else{hi=mid;}
  }
  let base=first+${words}u*lo;
  if(lo==count || words[base].x!=batch){return vec3f(0.);}
  let index=clamp(delay*floats(base).z,0.,31.);
  let i=base+1u+min(30u,u32(index));
  return mix(floats(i).xyz,floats(i+1u).xyz,index-f32(min(30u,u32(index))));
}`
}
