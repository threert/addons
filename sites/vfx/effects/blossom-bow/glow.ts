export const glowShader = `
fn bloomGlow(uv: vec4f, prm: vec4f, col: vec4f, worldPos: vec3f,
  t0: texture_2d<f32>, t1: texture_2d<f32>, t2: texture_2d<f32>, t3: texture_2d<f32>, t4: texture_2d<f32>, t5: texture_2d<f32>, t6: texture_2d<f32>, t7: texture_2d<f32>, rep: sampler, edgeSampler: sampler) -> vec4f {
  var p: vec2f = uv.xy;
  var kind: f32 = uv.z; var seed: f32 = uv.w;
  var q: vec4f = prm;
  var radialAA: f32 = fwidth(length(p)); var diamondAA: f32 = fwidth(abs(p.x) * 2.4 + abs(p.y));
  var r: f32 = length(p); var ang: f32 = atan2(p.y, p.x) / 6.2831853 + 0.5;
  var shape: f32 = 0.0; var core: f32 = 0.0; var dark: f32 = 0.0; var gain: f32 = 1.0;
  var extra: vec3f = vec3f(0.);

  var hotK: f32 = saturate(max(col.r, max(col.g, col.b)));
  var tuv: vec2f = saturate(p * 0.5 + 0.5);

  if (kind > 20.5) {
      let d = p.y + .42 * p.x * p.x;
      let flake = saturate(1. - p.x * p.x - 2. * d * d) * (.48 + .52 * smoothstep(-.15, .2, d));
      let flash = (exp2(-9. * r * r) + 3.4 * exp2(-69. * r * r)) * saturate(1. - r * r);
      return vec4f(col.rgb * select(flash, flake, kind > 21.5), 0.);
  }
  if (kind > 19.5)
  {

      var suv: vec2f = tuv;
      if (seed > 0.5) { suv.x = 1.0 - suv.x; }


      var drift: f32 = q.w;
      var flow: vec2f = vec2f(sin(drift + 6.28 * seed), cos(1.21 * drift + 4.2 * seed));
      var detailUV: vec2f = 0.5 + (suv - 0.5) * 1.23 + 0.14 * flow;
      var plume: f32 = bloomValue(textureSampleLevel(t2, edgeSampler, saturate(detailUV), 0));
      var distortion: vec2f = flow * ((plume - 0.5) * 0.10) * (1.0 - saturate(r));
      var m: f32 = bloomValue(textureSampleLevel(t2, edgeSampler, saturate(suv + distortion), 0));
      var separation: vec2f = p - q.xy;
      var lightK: f32 = q.z / (1.0 + dot(separation, separation) * 3.7);
      var billow: f32 = m * (0.71 + 0.35 * plume);
      shape = smoothstep(.01, .85, billow) * (1.0 - smoothstep(.18,.96,r)) * .68;
      gain = (0.44 + 0.67 * m) * col.a;
      var transmitted: vec3f = vec3f(1.5,.30,.55) * mix(vec3f(.73,.67,.84), vec3f(1.18,1.22,.63), saturate(4.3 * lightK));
      extra = transmitted * lightK * (0.29 + 0.66 * billow) * shape;
  }
  else if (kind > 9.5)
  {
      var chosen: vec4f;
      if (kind < 10.5) { chosen = textureSampleLevel(t0, rep, tuv, 0.); }
      else if (kind < 11.5) { chosen = textureSampleLevel(t1, edgeSampler, tuv, 0.); }
      else if (kind < 12.5) { chosen = textureSampleLevel(t2, edgeSampler, tuv, 0.); }
      else if (kind < 13.5) { chosen = textureSampleLevel(t3, rep, tuv, 0.); }
      else if (kind < 14.5) { chosen = textureSampleLevel(t4, rep, tuv, 0.); }
      else if (kind < 15.5) { chosen = textureSampleLevel(t5, rep, tuv, 0.); }
      else if (kind < 16.5) { chosen = textureSampleLevel(t6, edgeSampler, tuv, 0.); }
      else { chosen = textureSampleLevel(t7, rep, tuv, 0.); }
      var m: f32 = bloomValue(chosen);
      m *= mix(1.0, smoothstep(q.w * 0.6, q.w + 1e-3, r), step(0.001, q.w));
      shape = select(m, smoothstep(q.x, q.x + 0.06, m), q.x > 0.001);
      core = select(0., saturate((m - (1.0 - q.y)) / max(.001, q.y)), q.y > 0.001);
      if (kind < 11.5 && seed < 0.) {
        shape *= smoothstep(-.04, -seed, worldPos.y);
      }
      gain = q.z;
  }
  else if (kind < 0.5)
  {
      var g: f32 = saturate(1.0 - r);
      shape = pow(g, max(q.x, 0.5)) ;
      var width: f32 = max(q.y, 0.001);
      core = smoothstep(1.0 - width, 1.0 - width * 0.4, g) * step(0.01, q.y);
      gain = q.z;
  }
  else if (kind < 1.5)
  {

      var streakLine: f32 = exp(-abs(p.y) * q.x) * pow(saturate(1.0 - abs(p.x)), 1.6);
      var rays: f32 = pow(abs(cos(ang * 3.14159265 * q.y)), 26.0) * pow(saturate(1.0 - r), 2.2) * q.z;
      var dot0: f32 = pow(saturate(1.0 - r * 3.0), 2.0);
      shape = saturate(streakLine + rays + dot0);
      core = saturate(streakLine * 1.6 - 0.5 + dot0);
      gain = q.w;
  }
  else if (kind < 2.5)
  {
      var w: f32 = max(q.y, radialAA * 1.2);
      var flame: f32 = bloomRing(ang + seed, 24.0, r * 7.0 - seed * 3.0);
      var d: f32 = abs(r - q.x);
      var ring: f32 = 1.0 - smoothstep(w * 0.5, w, d);
      var corona: f32 = (1.0 - smoothstep(q.x, q.x + max(1e-4, q.w * (0.10 + 0.5 * flame)), r)) * step(q.x, r) * q.w;
      shape = saturate(ring + corona * 0.85);


      if (q.w < 0.001 && q.z < 0.001)
      {
          var sweep: f32 = fract(ang - seed);
          var head: f32 = exp2(-1450.0 * (sweep - .41) * (sweep - .41));
          var window: f32 = smoothstep(.0, .39, sweep) * (1.0 - smoothstep(.64, .99, sweep));
          shape *= (.09 + .93 * window + .69 * head) * saturate(q.y * 1.8 / max(w, 1e-4));
          core = .5 * head;
      }
      else { core = ring * saturate(q.w * 4.0 + q.z); }
      dark = (1.0 - smoothstep(q.x - w, q.x, r)) * q.z;
  }
  else if (kind < 3.5)
  {

      var d: f32 = abs(p.x) * 2.4 + abs(p.y);
      var w: f32 = max(diamondAA * 1.2, 0.02);
      shape = 1.0 - smoothstep(1.0 - w, 1.0, d);
      core = smoothstep(0.72, 0.8, d) * shape + step(0.0, p.x * (seed - 0.5)) * 0.35 * shape;
  }
  else if (kind < 4.5)
  {


      var cell: f32 = floor(seed * 3.999);
      var cuv: vec2f = (vec2f(cell % 2.0, floor(cell * 0.5)) + clamp(tuv, vec2f(.02), vec2f(.98))) * 0.5;
      var pt: vec4f = textureSampleLevel(t6, edgeSampler, cuv, 0);
      shape = smoothstep(0.30, 0.55, pt.a);
      var lum: f32 = sqrt(max(pt.r, max(pt.g, pt.b)));
      core = (1. - smoothstep(.30, .75, pt.a)) * shape * 0.35;
      gain = mix(0.50, 1.08, smoothstep(0.55, 1.0, lum)) * mix(0.8, 1.0, step(0.0, p.x * (seed - 0.5)));
  }
  else if (kind < 5.5)
  {

      var fade: f32 = (1. - smoothstep(.72, 1., r));
      var k: f32 = 36.0;
      var s1: f32 = bloomRing(ang + seed, k, r * 3.2 + q.x);
      var s2: f32 = bloomRing(ang + seed * 2.0 + r * 0.22, k * 2.0, r * 6.0 + q.x * 1.7);
      var streak: f32 = smoothstep(0.66, 0.72, s1 * 0.65 + s2 * 0.35) * smoothstep(0.05, 0.3, r) * fade;
      var wr: f32 = 0.035;
      var ring: f32 = (1.0 - smoothstep(0.0, wr, abs(r - q.y))) + (1.0 - smoothstep(0.0, wr * 4.0, q.y - r)) * step(r, q.y) * 0.18;
      ring *= q.z;

      var pet: f32 = abs(cos(ang * 6.2831853 * 4.0));
      var edge1: f32 = abs(r - (0.20 + 0.20 * pow(pet, 0.7)));
      var pet2: f32 = abs(sin(ang * 6.2831853 * 4.0));
      var edge2: f32 = abs(r - (0.12 + 0.12 * pow(pet2, 0.7)));
      var ew: f32 = max(radialAA * 1.5, 0.004);
      var emblem: f32 = ((1.0 - smoothstep(ew, ew * 2.0, edge1)) + (1.0 - smoothstep(ew, ew * 2.0, edge2)) * 0.7 + (1.0 - smoothstep(ew, ew * 2.0, abs(r - 0.46))) * 0.6) * q.w;
      var pool: f32 = pow(saturate(1.0 - r * 2.6), 2.0) * 0.4;
      shape = saturate(streak * 0.4 + ring + emblem * 0.8 + pool) * fade;
      core = saturate(ring * 0.7 + emblem * 0.25 + pool * 0.6);
  }
  else if (kind < 6.5)
  {

      var n1: f32 = bloomRing(ang + seed, 26.0, q.x); var n2: f32 = bloomRing(ang + seed * 3.1, 60.0, q.x * 1.7 + 5.0);
      var s: f32 = smoothstep(q.y, q.y + 0.22, n1 * 0.65 + n2 * 0.35);
      var fall: f32 = pow(saturate(1.0 - r), 1.5) * smoothstep(0.0, 0.07, r);
      shape = saturate(s * fall + pow(saturate(1.0 - r * 2.6), 2.0) * 0.5);
      core = pow(saturate(1.0 - r * 2.6), 2.0) * s * 0.4;
      gain = q.z;
  }
  else if (kind < 7.5)
  {

      var sp: vec2f = p * vec2f(2.2, 1.6);
      var n: f32 = bloomNoise(sp + vec2f(seed * 7.0, -q.x)) * 0.5 + bloomNoise(sp * 2.3 + vec2f(-seed * 3.0, -q.x * 1.7)) * 0.32 + bloomNoise(sp * 5.1 + vec2f(seed, -q.x * 2.6)) * 0.18;
      var mask: f32 = pow(saturate(1.0 - r), max(q.y, 0.3)) * smoothstep(-1.0, -0.55, p.y);
      var m: f32 = n * mask * 2.0;
      var lo: f32 = mix(0.15, 0.6, q.w);
      shape = smoothstep(lo, lo + 0.3, m) * mix(0.6, 1.0, smoothstep(lo + 0.2, lo + 0.5, m));
      gain = q.z;
  }
  else if (kind < 8.5)
  {

      var st: f32 = bloomRing(ang + seed, 48.0, 0.5) * 0.6 + bloomRing(ang + seed * 2.0, 110.0, 3.5) * 0.4;
      var edge: f32 = q.x + (st - 0.5) * q.y;
      var m: f32 = smoothstep(edge - q.w, edge, r);

      m *= mix(0.16, 1.0, smoothstep(seed - 0.03, seed + 0.12, p.y));
      shape = m * mix(1.0, 0.5 + 0.5 * st, saturate(q.x * 2.0 + 0.6));
      core = m * 0.21 * (1.0 - smoothstep(edge, edge + 0.5, r));
      gain = q.z;
  }
  else
  {

      var dir: vec2f = p / max(r, 1e-4);
      var sector: f32 = smoothstep(cos(q.x), cos(q.x * 0.55), dir.y);
      var st: f32 = bloomRing(ang + seed, 64.0, r * 2.0);
      var body: f32 = smoothstep(0.38, 0.62, st * 0.7 + sector * 0.42);
      var front: f32 = (1. - smoothstep(q.y - .3, q.y, r)) * smoothstep(0.02, 0.1, r);
      var rim: f32 = 1.0 - smoothstep(0.0, 0.045, abs(r - q.y));
      shape = saturate(sector * front * body + rim * sector) * (1. - smoothstep(.85, 1., r));
      core = saturate(rim + pow(saturate(1.0 - r / max(q.y, 0.01)), 3.0) * 0.5);
      gain = q.z;
  }

  var rgb: vec3f = (mix(col.rgb, vec3f(1.,.88,.94) * hotK, saturate(core)) * shape * gain + extra);
  var a: f32 = saturate(shape * col.a + dark);
  var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
  rgb /= 1.0 + 0.36 * max(0.0, peak - 1.25);
  return vec4f(rgb * vec3f(1.14,1.25,1.08), a);

}
fn bloomRing(ang: f32, k: f32, r: f32) -> f32 {
  var a: f32 = fract(ang) * k; var i0: f32 = floor(a); var f: f32 = a - i0; f = f * f * (3.0 - 2.0 * f);
  var r0: f32 = floor(r); var fr: f32 = r - r0; fr = fr * fr * (3.0 - 2.0 * fr);
  var i1: f32 = (i0 + 1.0) % k;
  return mix(mix(bloomHash(vec2f(i0, r0)), bloomHash(vec2f(i1, r0)), f), mix(bloomHash(vec2f(i0, r0 + 1.0)), bloomHash(vec2f(i1, r0 + 1.0)), f), fr);
}
`
