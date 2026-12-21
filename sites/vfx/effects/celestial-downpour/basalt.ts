// SC/FX/StarfallBasin, fractured ejecta and mineral seams.
import { code } from '../../shared/cosmic/common.ts'

export const slab = code(`
fn craterSlabs(p:vec3f,cam:vec3f,shape:vec4f,t:f32,mineral:texture_2d<f32>,smp:sampler)->vec4f{
      var n:vec3f= normalize(cross(dpdy(p), dpdx(p)));
      var viewDir:vec3f= normalize(cam - p);
      n *= select(1.,-1.,dot(n,viewDir)<0.);
      var stoneUV:vec2f= (p.xz + p.y * vec2f(.69,-.87)) * .43;
      var stone:f32= Mineral(mineral,smp,stoneUV);
      var grit:f32= Mineral(mineral,smp,stoneUV.yx * 3.1 + .32);
      var height:f32= saturate(shape.z);var id:f32= shape.y;
      var key:f32= saturate(dot(n, normalize(vec3f(.089136,.235573,.96776) + vec3f(.15,.2,-.12))));
      var sky:f32= saturate(n.y * .6 + .4);
      var skim:f32= 1. - saturate(dot(viewDir,n));
      var planes:f32= (.35 + .56*sky + .85*key) * (.38 + .62*height);
      var strata:f32= (.42 + .7*stone + .44*grit) * (.66 + id * .66);
      var carbon:vec3f= vec3f(.054,.061,.073) * planes * strata;
      carbon += vec3f(.054,.064,.072) * skim * skim * (.23 + stone) * sky;
      var heat:f32= (1.-smoothstep(.06,.71,t)) * (1.-smoothstep(.73,1.04,shape.w));
      var glaze:f32= (.32 + .68 * grit) * (.19 + .81 * (1.-height));
      carbon += vec3f(.019,.16,.31) * heat * glaze;
      carbon += vec3f(.68,.14,.014) * heat * smoothstep(.88,.98,id) * glaze;
      return vec4f(carbon, 1.);
}
fn Mineral(mineral:texture_2d<f32>,smp:sampler,p:vec2f)->f32{
  return saturate(dot(textureSample(mineral,smp,p).rgb,vec3f(.92,1.56,.51)));
}

`)

export const scorch = code(`
fn craterScorch(p:vec3f,shape:vec4f,t:f32,seed:f32,age:f32,mineral:texture_2d<f32>,smp:sampler,veinsMap:texture_2d<f32>,sv:sampler)->vec4f{
      var q:vec2f= shape.xy;
      var radius:f32= length(q);
      var domain:vec2f= q + seed * vec2f(23.3,-17.9);
      var strata:f32= Grain(domain * 4.6);
      var chips:f32= Grain(domain.yx * 13.7 + strata * .72);
      var stone:f32= Mineral(mineral,smp,p.xz * .34 + p.y * vec2f(.12,-.08));
      var grit:f32= Mineral(mineral,smp,p.zx * 1.43 + .56);
      var broken:f32= radius + (strata-.5)*.27 + (chips-.5)*.153 + (grit-.45)*.066;
      var edge:f32= 1. - smoothstep(.63, 1.01, broken);
      var outward:f32= 1. - smoothstep(.12 + 6.9*age, .32 + 6.9*age, broken);
      var dissolve:f32= t + .13*(chips-.5) + .096*(strata-.5) + .11*radius;
      var keep:f32= (1.-smoothstep(.78,1.06,dissolve)) * (1.-smoothstep(.91,1.,t));
      var exposure:f32= edge * outward * keep * (1.-smoothstep(1.01,1.115,radius));

      var warp:vec2f= vec2f(strata-.5,chips-.5) * vec2f(.086,.058) + (grit-.45)*.019;
      var veins:vec4f= textureSample(veinsMap,sv,.5 + (q+warp)*.498);
      var fissure:vec2f= select(veins.zw,veins.xy,seed<.5);
      var minor:vec2f= select(veins.xy,veins.zw,seed<.5);
      fissure = max(fissure, minor * smoothstep(.52,.84,strata) * .41);
      var ash:f32= (.52 + stone*.79 + grit*.47) * (.52 + chips*.48);
      var charred:vec3f= mix(vec3f(.009,.012,.019), vec3f(.045,.043,.046), smoothstep(.21,.86,broken)) * ash;
      charred *= 1. - fissure.y * .68;
      var alpha:f32= saturate(.92 + .12*strata - .19*smoothstep(.67,1.,broken));

      var spent:f32= .88*t + radius*.35 + (chips-.5)*.23 + (strata-.5)*.24;
      var liveHeat:f32= (1. - smoothstep(.49,.91,spent)) * (1. - smoothstep(.68,.94,t));
      var pulse:f32= .86 + .14*sin(age*5.4 + strata*13. + seed*45.);
      var heat:f32= liveHeat * pulse * (.69 + .46*chips) * (1. + .53*exp2(-age*4.7));
      var amber:f32= smoothstep(.74,.87,strata*.72 + chips*.28);
      var spark:f32= smoothstep(.78,.94,chips) * smoothstep(.56,.9,grit) * (1.-smoothstep(.65,.95,radius));
      var core:vec3f= mix(vec3f(.14,1.69,3.78), vec3f(2.9,.63,.055), amber);
      var local:vec3f= mix(vec3f(.006,.155,.47),vec3f(.48,.076,.009),amber);
      var seam:f32= smoothstep(.54,.77,chips*.63 + strata*.37)*(.58+.42*grit);
      var emission:vec3f= heat * (core*fissure.x*(.44+.87*chips) + local*(fissure.y+.63*seam) + vec3f(2.36,.43,.027)*spark + vec3f(.32,.062,.004)*seam);
      return vec4f((charred*alpha + emission)*exposure, alpha*exposure);
}
fn Mineral(mineral:texture_2d<f32>,smp:sampler,p:vec2f)->f32{
  return saturate(dot(textureSample(mineral,smp,p).rgb,vec3f(.92,1.56,.51)));
}

fn Hash(p:vec2f)->f32{
  var q=fract(p.xyx*vec3f(.1031,.11369,.13787));
  q+=dot(q,q.yzx+19.19);
  return fract((q.x+q.y)*q.z);
}
fn Grain(p:vec2f)->f32{
  let cell=floor(p);
  let f=smoothstep(vec2f(0.),vec2f(1.),fract(p));
  return mix(mix(Hash(cell),Hash(cell+vec2f(1.,0.)),f.x),
             mix(Hash(cell+vec2f(0.,1.)),Hash(cell+1.),f.x),f.y);
}

`)
