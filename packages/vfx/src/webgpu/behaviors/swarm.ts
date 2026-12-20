import type { BehaviorProgramPlan } from '../../behaviors/types.ts'
import { f } from './steering.ts'

/** 3D world hash. A repeated bucket is only a broad-phase alias, never a
 * periodic image of a particle. Each dimension >= 3 keeps 27 buckets unique. */
export function swarmBodies(program: BehaviorProgramPlan) {
  const m = program.swarm!,
    capacity = program.source.capacity
  const grid = `
    if(particleCount>${capacity}u){return;}
    let dimensions=vec3i(${m.buckets.join(',')});
    let raw=floor(particle.position/${f(m.radius)});
    let home=vec3i(clamp(raw,vec3f(-1e9),vec3f(1e9)));`
  function hash(cell: string) {
    return `
      let key=((${cell}%dimensions)+dimensions)%dimensions;
      let bucket=key.x+dimensions.x*(key.y+dimensions.y*key.z);`
  }
  // Each compacted slot sets a different bit in its bucket. The page pass
  // enumerates words, so duplicate atomic increments are impossible.
  const bin =
    grid +
    hash('home') +
    `
    add0(vec2i(i32(index>>5u),bucket),1u<<(index&31u));`
  const pages = `
    if(read0(cell.xy)!=0u){
      add0(vec2i(cell.x/32,cell.y),1u<<(u32(cell.x)&31u));
    }`
  const gather =
    grid +
    `
    let speed=length(particle.velocity);
    var separation=vec3f(0.);
    var alignment=vec3f(0.);
    var cohesion=vec3f(0.);
    var examined=0u;
    var neighbors=0u;
    var truncated=false;
    for(var visit=-1;visit<27 && !truncated;visit++){
      if(visit==13){continue;}
      let k=select(visit,13,visit<0);
      let location=home+vec3i(k%3-1,(k/3)%3-1,k/9-1);
      ${hash('location')}
      for(var page=0;page<read2Size.x && !truncated;page++){
        var activeWords=read2(vec2i(page,bucket));
        while(activeWords!=0u && !truncated){
          let word=(u32(page)<<5u)+firstTrailingBit(activeWords);
          activeWords&=activeWords-1u;
          var slots=read1(vec2i(i32(word),bucket));
          while(slots!=0u){
            let slot=(word<<5u)+firstTrailingBit(slots);
            slots&=slots-1u;
            if(slot==index || slot>=particleCount){continue;}
            if(examined==${program.candidates}u){truncated=true;break;}
            examined++;
            let peer=read0(i32(slot)).particle;
            let delta=peer.position-particle.position;
            let range=length(delta);
            if(range>${f(m.radius)}){continue;}
            if(range<${f(m.spacing)}){
              let fallback=vec3f(select(-1.,1.,slot<index),0.,0.);
              let away=select(fallback,-delta/max(range,1e-6),range>1e-6);
              separation+=away*(1.-range/${f(m.spacing)});
            }
            ${(m.viewCos ?? -1) > -1 ? 'if(dot(delta,particle.velocity)<' + f(m.viewCos!) + '*speed*range){continue;}' : ''}
            alignment+=peer.velocity;
            cohesion+=delta;
            neighbors++;
          }
        }
      }
    }
    var force=separation*${f(m.separation)};
    if(neighbors>0u){
      force+=(alignment/f32(neighbors)-particle.velocity)*${f(m.alignment)};
      force+=cohesion*(${f(m.cohesion)}/f32(neighbors));
    }
    let row=i32(index);
    write0(vec2i(0,row),force.x);
    write0(vec2i(1,row),force.y);
    write0(vec2i(2,row),force.z);
    write1(vec2i(0,row),examined);
    write1(vec2i(1,row),neighbors);
    write1(vec2i(2,row),u32(truncated));`
  return { bin, pages, gather }
}
