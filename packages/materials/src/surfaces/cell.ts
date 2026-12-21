import type { IsoSurfacePlan } from './plan.ts'

const signal = {
  density: 's.r * (1.0 - solid) - level',
  temperature: 's.g * (1.0 - solid) - level',
  emission: 's.b * (1.0 - solid) - level',
  solid: 'solid - level',
  distance: 'level - s.r',
}

/** Columns hold the vertex, outward normal, interpolated RGBA and three
 * signed face orientations plus an active bit. No lookup table or readback. */
export function cellShader(plan: IsoSurfacePlan) {
  return `
fn isoCell(
  c: vec3u, n: vec3u, lo: vec3f, hi: vec3f, step: vec3f, level: f32,
  s0: vec4f, s1: vec4f, s2: vec4f, s3: vec4f,
  s4: vec4f, s5: vec4f, s6: vec4f, s7: vec4f
) -> mat4x4f {
  let samples = array<vec4f,8>(s0,s1,s2,s3,s4,s5,s6,s7);
  var d: array<f32,8>;
  var inside = 0u;
  for(var h=0u; h<8u; h++) {
    let s = samples[h];
    let solid = saturate(s.a);
    let raw = ${signal[plan.channel]};
    // Coordinates 1..n refer to actual sample centers. Reflect the sign
    // half a cell beyond each wall to place a closed cut on the box face.
    let q = c + vec3u(h&1u,(h>>1u)&1u,h>>2u);
    let outside = any(q == vec3u(0)) || any(q > n);
    d[h] = ${plan.boundary === 'closed' ? 'select(raw,-abs(raw),outside)' : 'raw'};
    inside += select(0u,1u,d[h]>0.0);
  }
  if (inside==0u || inside==8u) { return mat4x4f(); }

  var p = vec3f(0);
  var hits = 0.0;
  var winding = vec3f(0);
  var fallback = vec3f(0);
  for(var k=0u; k<3u; k++) {
    let u=(k+1u)%3u;
    let v=(k+2u)%3u;
    for(var j=0u; j<4u; j++) {
      let a=((j&1u)<<u)|((j>>1u)<<v);
      let b=a|(1u<<k);
      if ((d[a]>0.0) == (d[b]>0.0)) { continue; }
      let t=clamp(d[a]/(d[a]-d[b]),1.0/65536.0,1.0-1.0/65536.0);
      p[k]+=t;
      p[u]+=f32(j&1u);
      p[v]+=f32(j>>1u);
      let direction=select(-1.0,1.0,d[a]>0.0);
      if(hits==0.0){ fallback[k]=direction; }
      hits+=1.0;
      if(j==0u && c[u]>0u && c[v]>0u){ winding[k]=direction; }
    }
  }
  p/=hits;

  var g=vec3f(0);
  for(var k=0u; k<3u; k++) {
    let u=(k+1u)%3u;
    let v=(k+2u)%3u;
    let a=1u<<k;
    let b=1u<<u;
    let e=1u<<v;
    let low=mix(d[0]-d[a],d[b]-d[b+a],p[u]);
    let high=mix(d[e]-d[e+a],d[b+e]-d[7],p[u]);
    g[k]=mix(low,high,p[v])/step[k];
  }
  // Rescale before normalizing so large physical gradients cannot overflow
  // the dot product. At a stationary saddle the first crossed edge wins.
  let peak=max(max(abs(g.x),abs(g.y)),abs(g.z));
  var normal=fallback;
  if(peak>0.0){ normal=normalize(g/peak); }
  let world=clamp(lo+(vec3f(c)+p-0.5)*step,lo,hi);
  let a=mix(mix(s0,s1,p.x),mix(s2,s3,p.x),p.y);
  let b=mix(mix(s4,s5,p.x),mix(s6,s7,p.x),p.y);
  return mat4x4f(vec4f(world,1),vec4f(normal,0),mix(a,b,p.z),vec4f(winding,1));
}`
}
