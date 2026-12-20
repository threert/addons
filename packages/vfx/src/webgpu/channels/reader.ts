import { expressions } from '../pool/ir.ts'
import type { PoolPlan } from '../pool/plan.ts'
import { alive, header, type ChannelState } from './state.ts'

/** Resolve every distinct (channel,source) once for the entire dispatch.
 * The particle kernel only loads a typed vec4 from its usual input buffer. */
export function readShader(plan: PoolPlan, state: ChannelState) {
  const { channelReads } = expressions(plan)
  if (!channelReads.length) return
  const begin = plan.sizes.input / 16 - plan.channels!.readWords / 4 + Number(plan.channels!.control)
  const groups = new Map<string, { address: string; loads: string[] }>()
  for (const [i, read] of channelReads.entries()) {
    const { name, source, column, type } = read
    const sender = source ? state.source(source) : 0
    const key = name + '/' + sender
    const ring = state.rings.get(name)!
    let group = groups.get(key)
    if (!group) {
      const params = [ring.base, ring.stride, ring.spec.capacity, ring.seconds, ring.micros, sender]
      group = { address: 'latest(' + params.map(n => n + 'u').join(',') + ')', loads: [] }
      groups.set(key, group)
    }
    const at = ring.columns[column],
      word = (i: number) => 'bank[row+' + (at + i) + 'u]'
    const values = [word(0), ...(type === 'vec3' ? [word(1), word(2)] : ['0u', '0u']), '1u']
    group.loads.push(
      'result[' + (begin + i) + 'u]=select(vec4u(0u),vec4u(' + values.join(',') + '),row!=0u);',
    )
  }
  const cases = [...groups.values()].map(
    ({ address, loads }, i) => 'case ' + i + 'u:{let row=' + address + ';' + loads.join('\n') + '}',
  )
  return `
@group(0) @binding(0) var<storage,read> bank:array<u32>;
@group(0) @binding(1) var<storage,read_write> result:array<vec4u>;
@group(0) @binding(2) var<uniform> clock:vec4u;
${alive}
fn latest(at:u32,stride:u32,cap:u32,sec:u32,us:u32,sender:u32)->u32 {
  let head=bank[at];
  for(var n=bank[at+1u];n>0u;n--){
    let row=at+${header}u+((head+n-1u)%cap)*stride;
    if(expired(bank[row+1u],bank[row+2u],sec,us)){break;}
    if(sender==0u || sender==bank[row+3u]){return row;}
  }
  return 0u;
}
@compute @workgroup_size(64) fn resolve(@builtin(local_invocation_index) lane:u32){
  for(var i=lane;i<${groups.size}u;i+=64u){
    switch(i){${cases.join('\n')}default:{}}
  }
}`
}
