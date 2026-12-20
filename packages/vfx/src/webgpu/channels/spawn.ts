import { width, type PoolPlan } from '../pool/plan.ts'
import { checked } from '../pool/device.ts'
import { routeKernel } from '../events/kernel.ts'
import { compileRoute } from '../events/device.ts'
import { alive, header, type ChannelState } from './state.ts'

function subscriptionKernel(state: ChannelState, plan: PoolPlan) {
  const spec = plan.channels!.subscription!
  const ring = state.rings.get(spec.channel)!
  const sender = spec.source ? state.source(spec.source) : 0
  const { base, stride, seconds, micros, columns } = ring
  const source = `
@group(1) @binding(1) var<storage,read> sourceLog:array<u32>;
@group(1) @binding(2) var<uniform> clock:vec4u;
${alive}
fn routeAt()->u32 {return words[2].x+words[0].w*${plan.commandWords / 4}u;}
fn sourceCapacity()->u32 {return ${ring.spec.capacity}u;}
fn sourceCount()->u32 {return sourceLog[${base + 1}u];}
fn message(i:u32)->u32 {
  return ${base + header}u+((sourceLog[${base}u]+i)%sourceCapacity())*${stride}u;
}
fn takeEvent(i:u32)->bool {
  let at=message(i);
  return sourceLog[at]>words[words[2].x-1u].y &&
    ${sender ? 'sourceLog[at+3u]==' + sender + 'u &&' : ''}
    !expired(sourceLog[at+1u],sourceLog[at+2u],${seconds}u,${micros}u);
}`
  const vector = (column: string | undefined, fallback = 'vec3f(0.)') =>
    column ? 'sourceXYZ(offset+' + columns[column] + 'u)' : fallback
  const ids = plan.provenance,
    depth = ids?.depth ?? 0
  const launch = `
  let offset=message(sourceIndex);
  let position=${vector(spec.position)};
  var normal=${vector(spec.normal)};
  ${
    spec.normal
      ? `
  let high=max(max(abs(normal.x),abs(normal.y)),abs(normal.z));
  if(high>0.){normal=normalize(normal/high);}else{normal=vec3f(0.,1.,0.);}`
      : ''
  }
  let velocity=${vector(spec.velocity)};
  let factors=vec4f(${vector(spec.tint, 'vec3f(1.)')},
    ${spec.gain ? 'bitcast<f32>(sourceLog[offset+' + columns[spec.gain] + 'u])' : '1.'});
  let id=randomSeed(randomSeed(sourceLog[offset+6u],sourceLog[offset]),
    randomSeed(sourceLog[offset+4u],sourceLog[offset+5u]));
  ${
    ids
      ? `
  var origin:array<u32,${ids.columns * 4}>;
  origin[0]=i%words[at].x;`
      : ''
  }${
    depth
      ? `
  for(var k=0u;k<${depth}u;k++){
    origin[k+2u]=hashNumber(randomSeed(id,k),origin[0]);
  }`
      : ''
  }${
    depth > 1
      ? `
  origin[${depth + 2}]=clock.x;
  origin[${depth + 3}]=clock.y;`
      : ''
  }`
  return routeKernel(plan, { source, launch })
}

// A subscription reuses the ordinary destination pool and scan scratch.
// The producer bank remains read-only for the duration of the epoch.
type Compiled = { code: string; pending: ReturnType<typeof compileRoute> }
const cache = new WeakMap<GPUBindGroupLayout, Compiled>()
export async function createSubscriber(
  state: ChannelState,
  plan: PoolPlan,
  group: GPUBindGroupLayout,
  bind: GPUBindGroup,
) {
  const { device } = state.registry
  const code = subscriptionKernel(state, plan)
  const prior = cache.get(group)
  const pending = prior?.code === code ? prior.pending : compileRoute(device, group, code, 2)
  cache.set(group, { code, pending })
  void pending.catch(() => {
    if (cache.get(group)?.pending === pending) cache.delete(group)
  })
  const { sources, programs } = await pending
  state.live()
  const bindings = await checked(device, () =>
    state.banks.map(buffer =>
      device.createBindGroup({
        label: 'VFX channels | subscription',
        layout: sources,
        entries: [
          { binding: 1, resource: { buffer } },
          { binding: 2, resource: { buffer: state.control } },
        ],
      }),
    ),
  )
  const groups = Math.ceil(plan.channels!.rows / width)
  const dispatch = [groups, 1, groups, plan.groups, 1]
  return (encoder: GPUCommandEncoder) => {
    const pass = encoder.beginComputePass({ label: 'VFX channels | receive' })
    pass.setBindGroup(0, bind)
    pass.setBindGroup(1, bindings[state.current])
    for (const [i, program] of programs.entries()) {
      pass.setPipeline(program)
      pass.dispatchWorkgroups(dispatch[i])
    }
    pass.end()
    return programs.length
  }
}
