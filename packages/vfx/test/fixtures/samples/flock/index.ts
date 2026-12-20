import type { SimulationStages } from '../../../../src/index.ts'
import type { GpuStageKernels } from '../../../../src/webgpu/stages/index.ts'
import { checkFlock, type FlockSettings } from './settings.ts'

export { defaultFlock, checkFlock, type FlockSettings } from './settings.ts'

/** Exact pair interactions in the eight neighboring XY cells and the
 * current cell. The Z axis of each grid is an occupancy bitset, never
 * a list with a per-cell admission limit. No private pool bindings. */
export function flockKernels(
  stages: SimulationStages,
  capacity: number,
  options: Partial<FlockSettings> = {},
): GpuStageKernels {
  const c = checkFlock(stages, capacity, options)
  const f = (n: number) => Math.fround(n) + 'f'
  const grid = (name: string) => `
    let dims=${name}Size.xy;
    let rawCell=vec2i(floor(particle.position.xy/${f(c.radius)}+vec2f(dims)*.5));
    let bin=((rawCell%dims)+dims)%dims;`
  return {
    flockHeading: {
      iterate: 'particles',
      reads: ['particles'],
      writes: ['particles'],
      body: `
        if(age==0. && all(particle.velocity.xy==vec2f(0.))){
          var bits=(identity.y+1u)*0x9e3779b9u;
          bits=(bits^(bits>>16u))*0x7feb352du;
          bits=(bits^(bits>>15u))*0x846ca68bu;
          let angle=f32((bits^(bits>>16u))>>8u)*(6.28318530718/16777216.);
          particle.velocity=vec3f(vec2f(cos(angle),sin(angle))*${f(c.cruiseSpeed)},0.);
        }
        particle.velocity.z=0.;`,
    },
    // Each dense slot sets a distinct bit. With a freshly cleared grid,
    // atomic addition is equivalent to OR and collisions cannot lose rows.
    flockBin: {
      iterate: 'particles',
      reads: ['particles'],
      writes: ['grid3d:u32'],
      body:
        grid('write0') +
        `
        add0(vec3i(bin,i32(index>>5u)),1u<<(index&31u));`,
    },
    flockPages: {
      iterate: 'grid3d',
      reads: ['grid3d:u32'],
      writes: ['grid3d:u32'],
      body: `
        if(read0(cell)!=0u){
          add0(vec3i(cell.xy,cell.z/32),1u<<(u32(cell.z)&31u));
        }`,
    },
    flockSteer: {
      iterate: 'particles',
      reads: ['particles', 'grid3d:u32', 'grid3d:u32'],
      writes: ['buffer:f32', 'buffer:f32', 'buffer:u32'],
      body:
        grid('read1') +
        `
        let extent=vec2f(dims)*${f(c.radius)};
        let v=particle.velocity.xy;
        var separation=vec2f(0.);
        var velocitySum=vec2f(0.);
        var offsetSum=vec2f(0.);
        var hits=0u;
        var tested=0u;
        for(var dy=-1;dy<=1;dy++){
          for(var dx=-1;dx<=1;dx++){
            let xy=(bin+vec2i(dx,dy)+dims)%dims;
            for(var page=0;page<read2Size.z;page++){
              var available=read2(vec3i(xy,page));
              while(available!=0u){
                let word=(u32(page)<<5u)+firstTrailingBit(available);
                available&=available-1u;
                var occupants=read1(vec3i(xy,i32(word)));
                while(occupants!=0u){
                  let slot=(word<<5u)+firstTrailingBit(occupants);
                  occupants&=occupants-1u;
                  if(slot==index || slot>=particleCount){continue;}
                  tested++;
                  let peer=read0(i32(slot)).particle;
                  let delta=peer.position.xy-particle.position.xy;
                  let offset=delta-extent*round(delta/extent);
                  let d2=dot(offset,offset);
                  if(d2>${f(c.radius * c.radius)}){continue;}
                  hits++;
                  velocitySum+=peer.velocity.xy;
                  offsetSum+=offset;
                  if(d2<${f(c.spacing * c.spacing)}){
                    let distanceToPeer=sqrt(d2);
                    let fallback=vec2f(select(-1.,1.,slot<index),0.);
                    let away=select(fallback,-offset/max(distanceToPeer,.000001),distanceToPeer>.000001);
                    separation+=away*(1.-distanceToPeer/${f(c.spacing)});
                  }
                }
              }
            }
          }
        }
        let speed=length(v);
        var acceleration=v*((${f(c.cruiseSpeed)}-speed)*${f(c.drive)}/max(speed,.00001));
        if(hits!=0u){
          let scale=1./f32(hits);
          acceleration+=separation*${f(c.separation)}
            +(velocitySum*scale-v)*${f(c.alignment)}
            +offsetSum*(scale*${f(c.cohesion)});
        }
        let bounded=acceleration*min(1.,${f(c.maxAcceleration)}/max(length(acceleration),.00001));
        write0(i32(index),bounded.x);
        write1(i32(index),bounded.y);
        write2(i32(index),(tested<<16u)|hits);`,
    },
    // The preceding stage reads a frozen view of the whole flock. Only
    // this final dispatch feeds the new velocities into the next pool step.
    flockCommit: {
      iterate: 'particles',
      reads: ['particles', 'buffer:f32', 'buffer:f32', 'grid3d:u32', 'buffer:u32'],
      writes: ['particles'],
      body: `
        let extent=vec2f(read3Size.xy)*${f(c.radius)};
        let xy=particle.position.xy;
        particle.position=vec3f(xy-extent*floor(xy/extent+.5),particle.position.z);
        let dv=vec2f(read1(i32(index)),read2(i32(index)))*dt;
        let v=particle.velocity.xy+dv;
        let speed=length(v);
        particle.velocity=vec3f(v*min(1.,${f(c.maxSpeed)}/max(speed,.00001)),0.);
        let nearby=f32(read4(i32(index))&65535u);
        particle.tint=vec3f(.55+.4*v.x/max(speed,.00001),.3+.65*min(1.,nearby/24.),.95);`,
    },
  }
}
