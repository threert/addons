/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { common, GRID, HZ, maxStep, stepAt, times } from './constants.ts'
import type { Timeline } from './constants.ts'

const kernels = /* wgsl */ `
${common}
const dims = vec3i(${GRID.join(',')});
const cell = .5;
const X = vec3i(1,0,0);
const Y = vec3i(0,1,0);
const Z = vec3i(0,0,1);

struct FlowFrame {
  hit: vec4f, // time, local hit position
  art: vec4f, // funnel radius, wind speed, padding
}
@group(0) @binding(0) var<uniform> flowFrame: FlowFrame;
@group(0) @binding(1) var previous: texture_3d<f32>;
@group(0) @binding(2) var cloud: texture_3d<f32>; // mass, heat
@group(0) @binding(3) var grain: texture_3d<f32>;
@group(0) @binding(4) var clampSampler: sampler;
@group(0) @binding(5) var repeatSampler: sampler;
@group(0) @binding(6) var next: texture_storage_3d<rgba16float, write>;
@group(0) @binding(7) var<storage,read_write> hot: array<f32>;
@group(0) @binding(8) var<storage,read_write> divergence: array<f32>;
@group(0) @binding(9) var<storage,read> pressure: array<f32>;
@group(0) @binding(10) var<storage,read_write> outPressure: array<f32>;
@group(0) @binding(11) var outCloud: texture_storage_3d<rgba16float,write>;
@group(0) @binding(12) var<storage,read_write> checkpoint: array<u32>;

fn linear(i:vec3i) -> i32 {
  return (i.z*dims.y+i.y)*dims.x+i.x;
}
fn bound(i:vec3i) -> vec3i { return clamp(i,vec3i(0),dims-1); }
fn velAt(i:vec3i) -> vec3f { return textureLoad(previous,bound(i),0).xyz; }
fn press(i:vec3i) -> f32 { return pressure[linear(bound(i))]; }

@compute @workgroup_size(8,4,8)
fn seed(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  textureStore(next,i,vec4f(0));
  textureStore(outCloud,i,vec4f(0));
  outPressure[linear(i)]=0.;
}

@compute @workgroup_size(8,4,8)
fn transport(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  let clock=flowFrame.hit;
  let t=clock.x;
  let dt=1./${HZ}.;
  let uv=(vec3f(i)+.5)/vec3f(dims);
  let p=vec3f(-30.,-4.6,-30.)+(vec3f(i)+.5)*cell;
  let back=uv-dt*textureLoad(previous,i,0).xyz/(vec3f(dims)*cell);
  let flow=textureSampleLevel(previous,clampSampler,back,0.);
  var heat=textureSampleLevel(cloud,clampSampler,back,0.).g;
  var vel=flow.xyz;
  var den=flow.w;
  let nc=p*.044-vec3f(.021,.164,-.013)*t;
  let curl=vec3f(textureSampleLevel(grain,repeatSampler,nc,0.).rg,textureSampleLevel(grain,repeatSampler,nc.yzx+.35,0.).r)-.5;
  let y=p.y;
  let age=t-1.68;
  let x=max(0.,t-1.81);
  let wind=windClock(t)*flowFrame.art.y;
  let speed=(1.4-.4*sq(.35/(x+.35)))*flowFrame.art.y;
  let q=p.xz-axis(y,t);
  let r=length(q);
  let radial=q/max(.05,r);
  let tanV=vec2f(-radial.y,radial.x);
  let up=saturate(y/30.);
  let sky=smoothstep(18.,30.,y);
  let spin=smoothstep(.13,.55,age)*(1.-smoothstep(5.35,6.45,age));
  let foot=exp2(-sq(y*.32));
  let funnel=spin*smoothstep(y-4.,y+2.,(age-.12)*43.)*(1.-smoothstep(27.,34.,y));
  let surge=smoothstep(-.044,.015,age)*exp(-max(age,0.)*4.6);
  let rad=(1.68+up*3.52+sky*3.9+foot*2.04)*flowFrame.art.x;
  let phi=atan2(q.y,q.x);
  let spiral=phi+y*.64-.26*max(y-13.,0.)-wind*6.72;
  let lobe=.5+.5*sin(spiral*2.+1.85*curl.r+1.15*sin(y*.85-t*4.3));
  let collar=exp2(-sq((r-rad*(.83+.25*lobe))/(rad*.44)));
  let turn=speed*mix(6.4,1.38,sky)*min(r,3.8+sky*7.8);
  let wave=sin(2.*phi+.21*r-1.57*wind);
  let shelf=exp2(-sq((y-25.-.153*r-3.8*curl.y-1.33*wave)*.37));
  let anvil=exp2(-sq((y-34.3-.058*r-4.7*curl.x)*.278));
  let cloudSrc=(shelf+.77*anvil)*smoothstep(.05,.94,t)*smoothstep(1.,4.8,r)*(1.-smoothstep(19.,28.,r));
  let reach=1.-smoothstep(rad*1.09,rad*2.65,r);
  var g=tanV*turn*(max(sky*smoothstep(0.,.7,t),spin)*(.43+.57*reach))
        +radial*(foot*(surge*37.-spin*min(13.,r*2.1))+sky*3.-2.8*reach*spin);
  var rise=spin*reach*(9.7+2.7*lobe)*(1.-sky)+foot*surge*4.8;
  let roll=exp2(-sq((r-14.)*.091)-sq((y-28.)*.137))*smoothstep(.1,.85,t);
  g+=radial*(y-28.)*roll*2.7;
  rise+=(14.-r)*roll*1.46;
  vel=mix(vel,vec3f(g.x,rise,g.y),1.-exp(-dt*10.5))+curl*dt*45.;
  let tip=25.*(1.-saturate((t-1.14)/.54));
  let bolt=smoothstep(1.05,1.18,t)*smoothstep(tip-1.,tip+.6,y)*(1.-smoothstep(.1,.56,age))*exp2(-sq(r/(.97+up*.68)));
  let mist=funnel*collar*(.36+.93*lobe)*(.71+curl.g*1.75);
  let base=foot*(surge*exp2(-r*r*.019)+spin*exp2(-sq((r-5.1)*.31))*.46);
  den=den*exp(-dt*1.63)+dt*max(0.,cloudSrc*(2.04+3.7*curl.x)+mist*3.24+base*4.1+bolt*5.7);
  heat=heat*exp(-dt*4.7)+dt*max(0.,bolt*19.+mist*(.45+6.5*sq(sq(lobe)))*saturate(1.-sky*.5)+base*3.1+cloudSrc*exp2(-r*.28)*3.5);
  if(clock.z>0.) {
    let delta=(p-clock.yzw)/1.96;
    let wake=exp2(-dot(delta,delta)*2.1);
    vel+=wake*vec3f(6.*tanV.x,7.5,6.*tanV.y);
    den+=.45*wake;
    heat+=1.42*wake;
  }
  if(age>5.35) {
    vel+=dt*vec3f(radial.x*14.,6.,radial.y*14.);
    den*=exp(-dt*1.15);
  }
  let edge=min(uv,1.-uv);
  let edgeMask=saturate(min(edge.x,min(edge.y,edge.z))*31.);
  textureStore(next,i,vec4f(clamp(vel,vec3f(-45.),vec3f(45.)),clamp(den,0.,3.))*edgeMask);
  hot[linear(i)]=clamp(heat,0.,3.)*edgeMask;
}

@compute @workgroup_size(8,4,8)
fn diverge(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  divergence[linear(i)]=quantizeToF16(.5*(velAt(i+X).x-velAt(i-X).x+velAt(i+Y).y-velAt(i-Y).y+velAt(i+Z).z-velAt(i-Z).z));
}

@compute @workgroup_size(8,4,8)
fn jacobi(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  let k=linear(i);
  outPressure[k]=quantizeToF16((press(i-X)+press(i+X)+press(i-Y)+press(i+Y)+press(i-Z)+press(i+Z)-divergence[k])/6.);
}

@compute @workgroup_size(8,4,8)
fn project(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  let grad=.5*vec3f(press(i+X)-press(i-X),press(i+Y)-press(i-Y),press(i+Z)-press(i-Z));
  let a=textureLoad(previous,i,0);
  textureStore(next,i,vec4f(a.xyz-grad*.69,a.w));
  textureStore(outCloud,i,vec4f(a.w,hot[linear(i)],0.,0.));
}

// Timeline checkpoints only store the six half-precision simulation fields.
// A restored step resumes advection and pressure projection on the same grid.
@compute @workgroup_size(8,4,8)
fn save(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  let k=linear(i);
  let v=textureLoad(previous,i,0);
  checkpoint[3*k]=pack2x16float(v.xy);
  checkpoint[3*k+1]=pack2x16float(v.zw);
  checkpoint[3*k+2]=pack2x16float(vec2f(textureLoad(cloud,i,0).g,pressure[k]));
}
@compute @workgroup_size(8,4,8)
fn restore(@builtin(global_invocation_id) idx:vec3u) {
  let i=vec3i(idx);
  let k=linear(i);
  let v=vec4f(unpack2x16float(checkpoint[3*k]),unpack2x16float(checkpoint[3*k+1]));
  let hp=unpack2x16float(checkpoint[3*k+2]);
  textureStore(next,i,v);
  textureStore(outCloud,i,vec4f(v.w,hp.x,0.,0.));
  outPressure[k]=hp.y;
}
`

const cells = GRID[0] * GRID[1] * GRID[2]
const period = HZ

interface Backend {
  device: GPUDevice
  get(t: T.Texture): { texture: GPUTexture }
}

function volume(name: string) {
  const t = new T.Storage3DTexture(...GRID)
  t.name = 'Vesper ' + name
  t.type = T.HalfFloatType
  t.generateMipmaps = false
  return t
}

export async function createFlow(renderer: T.WebGPURenderer, grain: T.Data3DTexture, timing: Timeline) {
  const backend = renderer.backend as unknown as Backend
  const device = backend.device
  const shader = device.createShaderModule({ label: 'VesperFlow', code: kernels })
  const cloud = volume('mass and heat')
  const flow = volume('velocity and mass')
  const scratch = volume('transport')
  function view(t: T.Texture) {
    renderer.initTexture(t)
    return backend.get(t).texture.createView()
  }
  const current = view(flow),
    advected = view(scratch),
    mass = view(cloud),
    noise = view(grain)
  const buffers: GPUBuffer[] = []
  function storage(label: string, size = cells * 4) {
    const buffer = device.createBuffer({ label: 'Vesper ' + label, size, usage: GPUBufferUsage.STORAGE })
    buffers.push(buffer)
    return { buffer }
  }
  const hot = storage('advected heat'),
    div = storage('divergence')
  const a = storage('pressure A'),
    b = storage('pressure B')
  const stride = Math.max(32, device.limits.minUniformBufferOffsetAlignment)
  const clock = device.createBuffer({
    label: 'Vesper fixed clock',
    size: stride * (maxStep + 1),
    usage: GPUBufferUsage.UNIFORM,
    mappedAtCreation: true,
  })
  const clockData = new Float32Array(clock.getMappedRange())
  for (let i = 0; i <= maxStep; i++) {
    const offset = (i * stride) / 4
    clockData[offset] = times[i]
    clockData[offset + 4] = timing.art.funnelRadius
    clockData[offset + 5] = timing.art.windSpeed
  }
  for (const hit of timing.hits) {
    clockData.set([hit.x, hit.y, hit.z], (hit.step * stride) / 4 + 1)
  }
  clock.unmap()
  const linear = { minFilter: 'linear', magFilter: 'linear' } as const
  const clamp = device.createSampler(linear)
  const repeat = device.createSampler({
    ...linear,
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    addressModeW: 'repeat',
  })
  const bindings: GPUBindGroupLayoutEntry[] = [
    { binding: 0, visibility: 4, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
    ...[1, 2, 3].map(binding => ({ binding, visibility: 4, texture: { viewDimension: '3d' as const } })),
    ...[4, 5].map(binding => ({ binding, visibility: 4, sampler: {} })),
    { binding: 6, visibility: 4, storageTexture: { format: 'rgba16float', viewDimension: '3d' } },
    { binding: 7, visibility: 4, buffer: { type: 'storage' } },
  ]
  const transportLayout = device.createBindGroupLayout({ entries: bindings })
  function pipeline(entryPoint: string) {
    return device.createComputePipelineAsync({
      label: 'Vesper ' + entryPoint,
      layout:
        entryPoint === 'transport'
          ? device.createPipelineLayout({ bindGroupLayouts: [transportLayout] })
          : 'auto',
      compute: { module: shader, entryPoint },
    })
  }
  const [seed, transport, diverge, jacobi, project, save, restore] = await Promise.all(
    ['seed', 'transport', 'diverge', 'jacobi', 'project', 'save', 'restore'].map(pipeline),
  ).catch(error => {
    releaseStorage()
    throw error
  })
  function bind(p: GPUComputePipeline, resources: Record<number, GPUBindingResource>) {
    return device.createBindGroup({
      layout: p.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([k, resource]) => ({ binding: Number(k), resource })),
    })
  }
  const gSeed = bind(seed, { 6: current, 10: a, 11: mass })
  const gAdv = bind(transport, {
    0: { buffer: clock, size: 32 },
    1: current,
    2: mass,
    3: noise,
    4: clamp,
    5: repeat,
    6: advected,
    7: hot,
  })
  const gDiv = bind(diverge, { 1: advected, 8: div })
  const gJac = [bind(jacobi, { 8: div, 9: a, 10: b }), bind(jacobi, { 8: div, 9: b, 10: a })]
  const gProj = bind(project, { 1: advected, 6: current, 7: hot, 9: a, 11: mass })
  const snapshots = new Map<number, GPUBindGroup>()
  let step = -1
  function seek(time: number) {
    const end = stepAt(time)
    if (step === end) return
    const encoder = device.createCommandEncoder({ label: 'Vesper dynamics' })
    const pass = encoder.beginComputePass()
    function run(p: GPUComputePipeline, g: GPUBindGroup, offset?: number) {
      pass.setPipeline(p)
      if (offset === undefined) pass.setBindGroup(0, g)
      else pass.setBindGroup(0, g, [offset])
      pass.dispatchWorkgroups(GRID[0] / 8, GRID[1] / 4, GRID[2] / 8)
    }
    let start = end - (end % period)
    while (start > 0 && !snapshots.has(start)) start -= period
    if (step > end || step < start) {
      step = start
      if (step === 0) run(seed, gSeed)
      else run(restore, snapshots.get(step)!)
    }
    while (step < end) {
      step++
      run(transport, gAdv, step * stride)
      run(diverge, gDiv)
      pass.setPipeline(jacobi)
      for (let j = 0; j < 6; j++) {
        pass.setBindGroup(0, gJac[j % 2])
        pass.dispatchWorkgroups(GRID[0] / 8, GRID[1] / 4, GRID[2] / 8)
      }
      run(project, gProj)
      if (step % period === 0 && !snapshots.has(step)) {
        const state = storage('state ' + step, cells * 12)
        run(save, bind(save, { 1: current, 2: mass, 9: a, 12: state }))
        snapshots.set(step, bind(restore, { 6: current, 10: a, 11: mass, 12: state }))
      }
    }
    pass.end()
    device.queue.submit([encoder.finish()])
  }
  // A control edit creates a fresh field. Build just the checkpoints up to
  // the requested frame, retaining the one-second command submission limit.
  function seekFrame(t: number) {
    const end = stepAt(t)
    if (step < 0) seek(0)
    let first = end - (end % period)
    while (first > step && first > 0 && !snapshots.has(first)) first -= period
    for (let i = first + period; i < end; i += period) seek(times[i])
    seek(t)
  }
  function releaseStorage() {
    for (const b of buffers) b.destroy()
    buffers.length = 0
    clock.destroy()
    cloud.dispose()
    flow.dispose()
    scratch.dispose()
  }
  return {
    cloud,
    seek: seekFrame,
    dispose() {
      snapshots.clear()
      releaseStorage()
    },
  }
}
