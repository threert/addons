import type { PlannedSimulationStage, SimulationStagePlan, StageAllocation } from '../../stages/index.ts'
import type { GpuParticleLayout } from '../pool/types.ts'

export const groupWidth = 64
export interface StageBinding {
  key: string
  write: boolean
}

const dimensions = (a: StageAllocation) => 'vec3i(' + a.size.join(',') + ')'

/** Use signed coordinates so an off-grid stencil sample cannot wrap to a
 * different row. Integer scatter kernels have an explicit atomic operation. */
function port(a: StageAllocation, index: number, write: boolean, binding: number) {
  const name = (write ? 'write' : 'read') + index
  const data = 'stageData' + binding,
    extent = name + 'Size',
    type = a.format
  const [coordinate, expand] =
    a.domain === 'buffer'
      ? ['i32', 'vec3i(at,0,0)']
      : a.domain === 'grid2d'
        ? ['vec2i', 'vec3i(at,0)']
        : ['vec3i', 'at']
  const integer = type !== 'f32'
  const storage = write && integer ? 'atomic<' + type + '>' : type
  const begin = `
const ${extent}=${dimensions(a)};
@group(0) @binding(${binding}) var<storage,${write ? 'read_write' : 'read'}> ${data}:array<${storage}>;
fn stageAddress${binding}(at:${coordinate})->i32 {
  let p=${expand};
  if(any(p<vec3i(0)) || any(p>=${extent})){return -1;}
  return p.x+${extent}.x*(p.y+${extent}.y*p.z);
}`
  if (!write)
    return (
      begin +
      `
fn ${name}(at:${coordinate})->${type} {
  let i=stageAddress${binding}(at);
  if(i<0){return ${type}(0);}
  return ${data}[i];
}`
    )
  const store = (fn: string, op: string) => `
fn ${fn}(at:${coordinate},value:${type}) {
  let i=stageAddress${binding}(at);
  if(i<0){stageOutside();return;}
  ${op}
}`
  if (integer)
    return (
      begin +
      store(name, `atomicStore(&${data}[i],value);`) +
      store('add' + index, `atomicAdd(&${data}[i],value);`)
    )
  return begin + store(name, `if(!stageFinite(vec4f(value))){stageInvalid();return;} ${data}[i]=value;`)
}

function particles(layout: GpuParticleLayout, capacity: number, port: number, write: boolean) {
  const stride = layout.stride / 16
  const row = (offset: number) => 'stageRows[base+' + offset / 16 + 'u]'
  const vec = (offset: number) => 'bitcast<vec4f>(' + row(offset) + ')'
  const save = (offset: number, value: string) => row(offset) + '=bitcast<vec4u>(' + value + ');'
  const source = `
struct StageParticle {
  position:vec3f, velocity:vec3f, offset:vec3f, size:f32, tint:vec3f, gain:f32,
}
struct StageSample {
  particle:StageParticle, identity:vec2u, age:f32, lifetime:f32, normal:vec3f,
}
@group(0) @binding(3) var<storage,read> stageDraw:vec4u;
@group(0) @binding(4) var<storage,${write ? 'read_write' : 'read'}> stageRows:array<vec4u>;
fn stageCount()->u32 {return min(stageDraw.y,${capacity}u);}
fn stageSample(index:u32)->StageSample {
  let base=index*${stride}u;
  let pa=${vec(layout.positionAge)};
  let vl=${vec(layout.velocityLifetime)};
  let os=${vec(layout.offsetSize)};
  let tg=${vec(layout.outputTintGain)};
  let local=StageParticle(pa.xyz,vl.xyz,os.xyz,os.w,tg.xyz,tg.w);
  return StageSample(local,${row(layout.identity)}.xy,pa.w,vl.w,${vec(layout.normalSize)}.xyz);
}`
  if (!write)
    return (
      source +
      `
fn read${port}(at:i32)->StageSample {
  if(at<0 || u32(at)>=stageCount()){return StageSample();}
  return stageSample(u32(at));
}`
    )
  // Never commit identity, flags, age, lifetime, base appearance or custom
  // fields. A bad result leaves the previous row intact for simulation and draw.
  return (
    source +
    `
fn stageStore(index:u32,p:StageParticle) {
  let base=index*${stride}u;
  let pa=vec4f(p.position,${vec(layout.positionAge)}.w);
  let vl=vec4f(p.velocity,${vec(layout.velocityLifetime)}.w);
  let os=vec4f(p.offset,p.size);
  let tg=vec4f(p.tint,p.gain);
  if(!stageFinite(pa) || !stageFinite(vl) || !stageFinite(os) || !stageFinite(tg) || os.w<0. || tg.w<0.){
    stageInvalid();
    return;
  }
  ${save(layout.positionAge, 'pa')}
  ${save(layout.velocityLifetime, 'vl')}
  ${save(layout.offsetSize, 'os')}
  ${save(layout.outputTintGain, 'tg')}
}`
  )
}

/** Only trusted registry text and validated numeric constants enter the
 * module. Resource and kernel identifiers never become WGSL identifiers. */
export function stageShader(
  plan: SimulationStagePlan,
  stage: PlannedSimulationStage,
  body: string,
  layout: GpuParticleLayout,
  capacity: number,
  groupsX: number,
) {
  const counter = 2 * plan.sequence.indexOf(stage)
  const bindings: StageBinding[] = [{ key: '$faults', write: true }]
  const fields: string[] = []
  const particleRead = stage.reads.indexOf('particles')
  const particleWrite = stage.writes.includes('particles')
  if (particleRead >= 0) {
    bindings.push({ key: '$draw', write: false }, { key: 'particles', write: particleWrite })
    fields.push(particles(layout, capacity, particleRead, particleWrite))
  }
  for (const write of [false, true]) {
    for (const [i, key] of (write ? stage.writes : stage.reads).entries()) {
      if (key === 'particles') continue
      fields.push(port(plan.resources[key], i, write, 2 + bindings.length))
      bindings.push({ key, write })
    }
  }
  const iterate = stage.iterate === 'particles'
  const resource = plan.resources[stage.iterate]
  const code = `
@group(0) @binding(0) var<uniform> stageFrame:vec4u;
@group(0) @binding(1) var<uniform> stageIteration:vec4u;
@group(0) @binding(2) var<storage,read_write> stageCounters:array<atomic<u32>>;
fn stageOutside(){atomicAdd(&stageCounters[${counter + 1}u],1u);}
fn stageInvalid(){atomicAdd(&stageCounters[${counter}u],1u);}
fn stageFinite(a:vec4f)->bool {
  let exponent=vec4u(0x7f800000u);
  return all((bitcast<vec4u>(a)&exponent)!=exponent);
}
${fields.join('\n')}

@compute @workgroup_size(${groupWidth})
fn main(@builtin(global_invocation_id) invocation:vec3u) {
  let index=invocation.x+invocation.y*${groupsX * groupWidth}u;
  ${particleRead >= 0 ? 'let particleCount=stageCount();' : ''}
  if(index>=${iterate ? 'particleCount' : resource.length + 'u'}){return;}
  let size=${iterate ? 'vec3i(i32(particleCount),1,1)' : dimensions(resource)};
  let cell=vec3i(i32(index)%size.x,(i32(index)/size.x)%size.y,i32(index)/(size.x*size.y));
  let dt=bitcast<f32>(stageFrame.y);
  let time=bitcast<f32>(stageFrame.z);
  let frame=stageFrame.x;
  let iteration=stageIteration.x;
  let iterations=${stage.iterations}u;
  ${
    iterate
      ? `let stageInput=stageSample(index);
  let identity=stageInput.identity;
  let age=stageInput.age;
  let lifetime=stageInput.lifetime;
  let normal=stageInput.normal;
  ${particleWrite ? 'var' : 'let'} particle=stageInput.particle;`
      : ''
  }
  {
    ${body}
  }
  ${particleWrite ? 'stageStore(index,particle);' : ''}
}`
  return { code, bindings }
}
