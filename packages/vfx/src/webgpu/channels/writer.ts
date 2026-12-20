import type { DataIR } from '../../data/types.ts'
import type { PoolPlan } from '../pool/plan.ts'

/** Sparse publication is indexed by the dispatch's input row (or the
 * destination of a birth). The subsequent scan preserves compacted order
 * without an atomic race between two messages targeting the same ring slot. */
export function channelWriter(plan: PoolPlan, compile: (node: DataIR) => string, drain: () => string) {
  const spec = plan.emitter.publish
  if (!spec) return ''
  const kind = { birth: 0, contact: 1, death: 2 }[spec.on]
  const declarations: string[] = [],
    checks = ['(p.identity.w&BAD)==0u'],
    writes: string[] = []
  let words = 1
  for (const [i, { type, read }] of spec.writes.entries()) {
    const key = 'payload' + i,
      code = compile(read.ir)
    declarations.push(drain(), 'let ' + key + '=' + code + ';')
    if (type !== 'uint') checks.push('finite4(vec4f(' + key + (type === 'vec3' ? ',0.))' : ',0.,0.,0.))'))
    for (const lane of type === 'vec3' ? ['.x', '.y', '.z'] : ['']) {
      writes.push('logRows.outgoing[at+' + words++ + 'u]=bitcast<u32>(' + key + lane + ');')
    }
  }
  return `
  if(kind==${kind}u){
    let now=time;
    let stamp=u32(floor(now*HZ));
    let dt=0.;
    var p=source;
    p.pa=vec4f(position,age);
    p.vl=vec4f(velocity,life);
    ${kind ? 'p.ns=vec4f(axis,p.ns.w);' : ''}
    ${declarations.join('\n')}
    if(${checks.join(' && ')}){
      let at=CAP+destination*${words}u;
      logRows.outgoing[destination]=p.identity.x;
      logRows.outgoing[at]=p.identity.y;
      ${writes.join('\n')}
    }else{atomicAdd(&logRows.pubFaults,1u);}
  }`
}
