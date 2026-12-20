import type { SimulationStages } from '../../src/stages/index.ts'
import type { GpuStageKernels } from '../../src/webgpu/stages/index.ts'

/** The serialized effect contains only the neighborhood, field and row contracts. */
export const stages = {
  resources: {
    density: { kind: 'grid', size: [9, 7, 3], format: 'u32' },
    plane: { kind: 'grid', size: [9, 7], format: 'u32' },
    memory: { kind: 'buffer', length: 9, format: 'i32' },
    pressure: { kind: 'grid', size: [9, 7], format: 'f32' },
  },
  sequence: [
    {
      id: 'bin',
      kernel: 'histogram',
      iterate: 'particles',
      reads: ['particles'],
      writes: ['density'],
      clear: ['density'],
    },
    {
      id: 'project',
      kernel: 'collapse',
      iterate: 'density',
      reads: ['density'],
      writes: ['plane'],
      clear: ['plane'],
    },
    { id: 'blur', kernel: 'stencil', iterate: 'plane', reads: ['plane'], writes: ['plane'], iterations: 3 },
    {
      id: 'accumulate',
      kernel: 'accumulate',
      iterate: 'memory',
      reads: ['memory', 'plane'],
      writes: ['memory'],
    },
    {
      id: 'relax',
      kernel: 'relax',
      iterate: 'pressure',
      reads: ['pressure', 'plane', 'memory'],
      writes: ['pressure'],
      iterations: 2,
    },
    {
      id: 'apply',
      kernel: 'response',
      iterate: 'particles',
      reads: ['particles', 'pressure'],
      writes: ['particles'],
    },
  ],
} as const satisfies SimulationStages

/** Registered outside the effect. The same implementation can bind other
 * resources with compatible ranks and scalar types. */
export const kernels = {
  histogram: {
    iterate: 'particles',
    reads: ['particles'],
    writes: ['grid3d:u32'],
    body: `
    let bin=vec3i(round(particle.position*4.))+write0Size/2;
    add0(bin,1u);`,
  },
  collapse: {
    iterate: 'grid3d',
    reads: ['grid3d:u32'],
    writes: ['grid2d:u32'],
    body: `
    add0(cell.xy,read0(cell));`,
  },
  stencil: {
    iterate: 'grid2d',
    reads: ['grid2d:u32'],
    writes: ['grid2d:u32'],
    body: `
    let dx=vec2i(1,0);
    let dy=vec2i(0,1);
    let a=cell.xy;
    write0(a,2u*read0(a)+read0(a+dx)+read0(a-dx)+read0(a+dy)+read0(a-dy)+iteration);`,
  },
  accumulate: {
    iterate: 'buffer',
    reads: ['buffer:i32', 'grid2d:u32'],
    writes: ['buffer:i32'],
    body: `
    let row=read1Size.y/2;
    write0(cell.x,read0(cell.x)+i32(read1(vec2i(cell.x,row)))-50);`,
  },
  relax: {
    iterate: 'grid2d',
    reads: ['grid2d:f32', 'grid2d:u32', 'buffer:i32'],
    writes: ['grid2d:f32'],
    body: `
    if(iteration+1u<iterations || cell.x<size.x-1){
      let push=(f32(read1(cell.xy))+f32(read2(cell.x))+f32(frame))/8192.;
      write0(cell.xy,(read0(cell.xy)+push)*.5);
    }`,
  },
  response: {
    iterate: 'particles',
    reads: ['particles', 'grid2d:f32'],
    writes: ['particles'],
    body: `
    let bin=vec2i(round(particle.position.xy*4.))+read1Size.xy/2;
    let force=read1(bin);
    particle.velocity.x+=.03125+dt*force;
    if(frame==1u){particle.position.y+=.25;}
    particle.tint=vec3f(clamp(force,.125,.875),.25,.5);
    particle.gain=1.+f32(identity.y%4u)/8.;`,
  },
} as const satisfies GpuStageKernels
