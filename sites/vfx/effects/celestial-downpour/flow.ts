/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import type { Cast } from '../../shared/cosmic/common.ts'

const solver = `
@group(0) @binding(0) var<uniform> clock:vec4f;
@group(0) @binding(1) var fluid:texture_3d<f32>;
@group(0) @binding(2) var field:texture_storage_3d<rgba16float,write>;
@group(0) @binding(3) var grain:texture_3d<f32>;
@group(0) @binding(4) var edge:sampler;
@group(0) @binding(5) var looped:sampler;
@group(0) @binding(6) var<storage,read_write> flow:array<vec4f>;
@group(0) @binding(7) var<storage,read_write> pressure:array<f32>;
@group(0) @binding(8) var<storage,read_write> solution:array<f32>;
@group(0) @binding(9) var<storage,read_write> divergence:array<f32>;

const grid=vec3f(56.,28.,56.);
const span=grid*.16;
const X=vec3i(1,0,0);
const Y=vec3i(0,1,0);
const Z=vec3i(0,0,1);
fn indexOfCell(i:vec3i)->u32{
  let c=clamp(i,vec3i(0),vec3i(55,27,55));
  return u32(c.x+56*(c.y+28*c.z));
}
fn sq(x:f32)->f32{return x*x;}
fn P(c:vec3i)->f32{return pressure[indexOfCell(c)];}
@compute @workgroup_size(8,4,8)
fn resetField(@builtin(global_invocation_id) uid:vec3u){
  let i=vec3i(uid);
  textureStore(field,i,vec4f(0.));
  pressure[indexOfCell(i)]=0.;
}
@compute @workgroup_size(8,4,8)
fn transport(@builtin(global_invocation_id) uid:vec3u){
  let i=vec3i(uid);
  let dt=clock.y;let seed=clock.z;
  let t=clock.x/(1.+.14*clock.w);
  let uv=(vec3f(i)+.5)/grid;
  let p=(uv-vec3f(.5,0.,.5))*span+vec3f(0.,-.22,0.);
  let back=uv-dt*textureLoad(fluid,i,0).xyz/span;
  let advected=textureSampleLevel(fluid,edge,back,0.);
  var v=advected.xyz*exp2(-1.82*dt);
  var density=advected.w*exp2(-(.66+.58*smoothstep(1.8,3.2,t))*dt);
  let r=length(p.xz);
  let axis=p.xz/max(.06,r);
  let side=vec2f(-axis.y,axis.x);
  let tile=seed*vec3f(1.,1.37,2.31);
  let eddy=textureSampleLevel(grain,looped,tile+(p-vec3f(.17,.48,-.13)*t)*.048,0.)-.5;
  let bed=textureSampleLevel(grain,looped,tile+vec3f(p.x,0.,p.z)*.039,0.);
  let lobes=smoothstep(.21,.79,bed.x*.74+bed.w*.26);
  let pulse=1.-smoothstep(.07,.36,t);
  let front=1.01+1.23*(1.-exp2(-6.2*t))+.48*(bed.z-.5);
  let dx=r-front;
  let dy=p.y-.48-.24*(bed.y-.5);
  let ring=exp2(-sq(dx*1.96)-sq(dy*2.24));
  let shock=pulse*ring*(.41+1.16*lobes);
  let vent=exp2(-sq((r-1.14-.56*(bed.y-.5))*2.43)-sq((p.y-.19)*2.62))
          *smoothstep(.24,.77,bed.w)*(1.-smoothstep(.56,1.83,t));
  density+=dt*(shock*12.6+vent*(1.12+1.85*lobes));
  let outForce=shock*(15.-92.*dy);
  let upForce=shock*(8.+69.*dx)+vent*(2.6+5.*lobes);
  let wind=vec2f(.44+.25*seed,-.21+.38*seed);
  let across=axis*outForce+side*((bed.y-.5)*22.*shock+eddy.w*3.*vent)+wind*smoothstep(.03,.91,p.y);
  v+=dt*vec3f(across.x,upForce+min(1.6,density)*1.42,across.y);
  v+=dt*eddy.xyz*(1.23+6.6*saturate(density)+9.*shock);
  let rim=min(uv,1.-uv);
  let sponge=saturate(min(min(rim.x,rim.z),1.-uv.y)*24.);
  if(i.y==0){v.y=max(0.,v.y);}
  flow[indexOfCell(i)]=vec4f(clamp(v,vec3f(-7.),vec3f(7.)),clamp(density,0.,2.55))*sponge;
}
@compute @workgroup_size(8,4,8)
fn diverge(@builtin(global_invocation_id) uid:vec3u){
  let i=vec3i(uid);let key=indexOfCell(i);
  let v=flow[key].xyz;
  var prev=vec3f(flow[indexOfCell(i-X)].x,flow[indexOfCell(i-Y)].y,flow[indexOfCell(i-Z)].z);
  if(i.y==0){prev.y=0.;}
  divergence[key]=dot(v-prev,vec3f(1.));
}
@compute @workgroup_size(8,4,8)
fn jacobi(@builtin(global_invocation_id) uid:vec3u){
  let i=vec3i(uid);let key=indexOfCell(i);
  let near=P(i-X)+P(i+X)+P(i-Y)+P(i+Y)+P(i-Z)+P(i+Z);
  solution[key]=(near-divergence[key])/6.;
}
@compute @workgroup_size(8,4,8)
fn project(@builtin(global_invocation_id) uid:vec3u){
  let i=vec3i(uid);let key=indexOfCell(i);
  let grad=vec3f(P(i+X),P(i+Y),P(i+Z))-pressure[key];
  let a=flow[key];
  textureStore(field,i,vec4f(a.xyz-grad,a.w));
}
`

function noise(cast: Cast) {
  const a = new Uint16Array(32 ** 3 * 4)
  const offsets = [1, 1619, 67003, 357239]
  for (let i = 0; i < a.length; i++) {
    let k = (i >>> 2) + offsets[i % 4]
    k = Math.imul(k ^ (k >>> 16), 0x7feb352d)
    k = Math.imul(k ^ (k >>> 15), 0x846ca68b)
    a[i] = T.DataUtils.toHalfFloat(((k ^ (k >>> 16)) & 65535) / 65535)
  }
  const tile = cast.hold(new T.Data3DTexture(a, 32, 32, 32))
  tile.type = T.HalfFloatType
  tile.format = T.RGBAFormat
  tile.needsUpdate = true
  tile.wrapS = tile.wrapT = tile.wrapR = T.RepeatWrapping
  tile.minFilter = tile.magFilter = T.LinearFilter
  return tile
}

interface Backend {
  device: GPUDevice
  get: (t: T.Texture) => { texture: GPUTexture }
}
export interface Plume {
  id: number
  seed: number
  last: boolean
  start: number
  end: number
  retire: number
  slot: number
  life: number
  radius: number
  center: T.Vector3
}

export async function fluid(cast: Cast, events: Plume[]) {
  const r = cast.host.renderer,
    backend = r.backend as unknown as Backend,
    device = backend.device
  const bind = (t: T.Texture) => {
    r.initTexture(t)
    return backend.get(t).texture.createView()
  }
  function alloc(size: number, usage: number) {
    const b = device.createBuffer({ size, usage })
    cast.hold({
      dispose() {
        b.destroy()
      },
    })
    return b
  }
  const module = device.createShaderModule({ code: solver, label: 'StarfallMistFlow' })
  const steps = ['resetField', 'transport', 'diverge', 'jacobi', 'project']
  const kernels = await Promise.all(
    steps.map(entryPoint =>
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint },
        label: 'Starfall | ' + entryPoint,
      }),
    ),
  )
  const stride = Math.max(16, device.limits.minUniformBufferOffsetAlignment)
  const table = new Float32Array((stride / 4) * events.length * 136)
  for (let e = 0; e < events.length; e++)
    for (let j = 0; j < 136; j++) {
      table.set([j / 30, 1 / 30, events[e].seed, +events[e].last], ((e * 136 + j) * stride) / 4)
    }
  const clocks = alloc(table.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
  device.queue.writeBuffer(clocks, 0, table)
  const noiseMap = noise(cast),
    tile = bind(noiseMap)
  const filtering: GPUSamplerDescriptor = { magFilter: 'linear', minFilter: 'linear' }
  const edge = device.createSampler(filtering),
    loop = device.createSampler({
      ...filtering,
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
    })
  const store = (n = 1) => ({ buffer: alloc(56 * 28 * 56 * 4 * n, GPUBufferUsage.STORAGE) })
  const conveyor = store(4),
    tmp = store(),
    div = store()
  type Step = (pass: GPUComputePassEncoder) => void
  function job(kernel: number, resources: Record<number, GPUBindingResource>): Step {
    const pipeline = kernels[kernel]
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([key, resource]) => ({ binding: Number(key), resource })),
    })
    return pass => {
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(7, 7, 7)
    }
  }
  const divergence = job(2, { 6: conveyor, 9: div })
  const slots = Array.from({ length: 3 }, () => {
    const volume = cast.hold(new T.Storage3DTexture(56, 28, 56))
    volume.name = 'Starfall | pressure projected mist'
    volume.type = T.HalfFloatType
    volume.format = T.RGBAFormat
    volume.generateMipmaps = false
    const field = bind(volume),
      pressure = store()
    const reset = job(0, { 2: field, 7: pressure })
    const jacobiA = job(3, { 7: pressure, 8: tmp, 9: div }),
      jacobiB = job(3, { 7: tmp, 8: pressure, 9: div })
    const project = job(4, { 2: field, 6: conveyor, 7: pressure })
    const transport = new Map<number, Step>()
    let event = -1,
      count = 0
    function simulate(encoder: GPUCommandEncoder, id: number, total: number) {
      if (event === id && count === total) return
      const pass = encoder.beginComputePass()
      if (event !== id || count > total) {
        reset(pass)
        event = id
        count = 0
      }
      while (count < total) {
        const step = id * 136 + count
        let advect = transport.get(step)
        if (!advect) {
          advect = job(1, {
            0: { buffer: clocks, offset: step * stride, size: 16 },
            1: field,
            3: tile,
            4: edge,
            5: loop,
            6: conveyor,
          })
          transport.set(step, advect)
        }
        advect(pass)
        divergence(pass)
        jacobiA(pass)
        jacobiB(pass)
        jacobiA(pass)
        jacobiB(pass)
        project(pass)
        count++
      }
      pass.end()
    }
    return { volume, simulate }
  })
  return { device, slots, noiseMap }
}
