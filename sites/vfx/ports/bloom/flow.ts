export const flowShader = `
fn bloomFlow(uv: vec4f, prm: vec4f, col: vec4f,
  f1: texture_2d<f32>, f2: texture_2d<f32>, f3: texture_2d<f32>, f4: texture_2d<f32>, rep: sampler, edgeSampler: sampler) -> vec4f {
  var u: f32 = uv.x; var v: f32 = uv.y; var seed: f32 = uv.z; var scroll: f32 = uv.w;

  var drawLight: bool = prm.x<0.;
  var cut: f32 = abs(prm.x); var density: f32 = prm.y; var gain: f32 = prm.z; var coreW: f32 = prm.w;

  if (density < -49.5) { return bloomMantle(u, v, seed, scroll, gain, coreW, col.rgb, f1, f2, rep); }

  var ends: f32 = smoothstep(0.0, 0.32, u) * (1.0 - smoothstep(0.86, 1.0, u));
  var across: f32 = 1.0 - abs(v);

  var m: f32; var texCore: f32 = -1.0; var body: f32 = 1.0; var filament: f32 = 0.0; var sheen: f32 = 0.0;
  if (density < -0.5)
  {
      var code: f32 = -density; var id: f32 = floor(code * 0.1 + 1e-3); var tiles: f32 = code - id * 10.0;


      var along: f32 = u * max(tiles, 1.0);
      var billow: f32 = bloomNoise(vec2f(along * 3.2 - scroll * 0.74, seed * 7.1 + v * 1.45));
      var crossUV: f32 = v + (billow - 0.5) * (0.31 * across);
      var vv: f32 = clamp(crossUV * 0.5 + 0.5, 0.003, 0.997);
      var tx: vec4f;
      if (id < 1.5) { tx = textureSampleLevel(f1, rep, vec2f(u * tiles - scroll * 0.2 + seed * 0.37, vv), 0); }
      else if (id < 2.5) { tx = textureSampleLevel(f2, rep, vec2f(u * tiles - scroll * 0.2 + seed * 0.37, vv), 0); }
      else if (id < 3.5) { tx = textureSampleLevel(f3, rep, vec2f(clamp(u, 0.005, 0.995), vv), 0); }
      else { tx = textureSampleLevel(f4, edgeSampler, vec2f(clamp(1.0 - u, 0.005, 0.995), vv), 0); }
      var tv: f32 = sqrt(max(tx.r, max(tx.g, tx.b))) * tx.a;
      var eddyUV: vec2f = vec2f(along * 1.62 - scroll * 0.49 + seed * 0.29,
                            0.5 + crossUV * 0.28 + 0.045 * (billow - 0.5));
      var mist: f32 = bloomValue(textureSampleLevel(f2, rep, eddyUV, 0));
      var strandUV: f32 = crossUV * 5.8 + 0.73 * billow + 0.38 * mist + 0.35 * along - 0.12 * scroll + seed;
      var grain: f32 = bloomNoise(vec2f(along * 4.2 - scroll * 1.65, strandUV * 1.6));
      var threadMask: f32 = bloomTrace(fract(strandUV) - 0.5, 0.059, fwidth(strandUV));
      var tile: f32 = step(id, 2.5);
      var envelope: f32 = mix(1.0, ends, tile) * smoothstep(0.0, 0.13, across);
      m = tv * (0.63 + 0.40 * billow + 0.39 * mist) * envelope;
      body = saturate(0.16 + tv * 0.25 + mist * 0.68 + grain * 0.48);
      sheen = smoothstep(0.25, 0.75, mist) * (0.24 + 0.76 * grain);
      filament = threadMask * smoothstep(0.24, 0.67, grain) * (0.22 + 0.78 * body);
      texCore = smoothstep(0.76, 0.98, tv) * (0.16 + 0.59 * sheen);
  }
  else
  {
      var n: f32 = bloomNoise(vec2f(u * density - scroll, v * 2.6 + seed * 17.0)) * 0.62
              + bloomNoise(vec2f(u * density * 2.7 - scroll * 1.6, v * 6.0 + seed * 41.0)) * 0.38;
      m = across * ends * (0.55 + 0.9 * n);
  }
  var w: f32 = max(fwidth(m) * 1.2, 0.012);
  var lo: f32 = mix(0.04, 0.62, cut);
  var soft: f32 = select(0.0, 0.20, density < -0.5);
  var shape: f32 = smoothstep(lo * (1.0-soft), lo + w + soft, m);
  if (density < -0.5)
  {
      var unravel: f32 = smoothstep(0.01, 0.24, u) * (1.0 - smoothstep(.77,.997,u));
      shape *= unravel * smoothstep(.015,.35,across) * (0.24 + 0.76 * saturate(1.16*m));
  }
  var hi: f32 = lo + 0.18 + (1.0 - coreW) * 0.5;
  var core: f32 = smoothstep(hi, hi + w * 1.5, m) * saturate(coreW * 1.25);

  if (texCore >= 0.0) { core = max(texCore, core * 0.5) * saturate(coreW * 1.25) * shape; }

  var lip: f32 = 1.0 - 0.3 * (1.0 - smoothstep(lo + w, lo + w + 0.12, m));

  var tint: vec3f = col.rgb * lip;
  var a: f32 = shape * col.a;
  var fine: f32 = 1.0 - smoothstep(0.085, 0.24, fwidth(v));
  if (density < -0.5)
  {

      var strandLight: f32 = filament * fine;
      tint *= mix(vec3f(0.29, 0.14, 0.40), vec3f(1.14, 1.0, 1.17), body * body);
      tint += vec3f(1.0, 0.17, 0.53) * (0.78 * sheen + 0.16 * body);
      tint += vec3f(1.74, 0.75, 1.14) * strandLight;
      tint += vec3f(0.86, 0.072, 0.25) * sheen * body;
      a *= 0.56 + 0.44 * body;
      if(drawLight){
          var crest: f32 = v-.19*sin(8.3*u-1.36*scroll+seed)-.084*sin(17.*u+seed);
          var pulse: f32 = .5+.5*sin(12.8*u-2.57*scroll+seed+2.74*v);
          var ridge: f32 = exp2(-32.*crest*crest)*(.24+.76*pulse);
          tint+=vec3f(1.84,.42,.78)*(ridge+.53*strandLight);
          tint+=vec3f(.56,.093,.32)*body*(.57+.43*pulse);
          a*=.72;
      }
  }
  var rgb: vec3f = mix(tint, vec3f(1., .86, .93), core) * shape * gain;
  var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
  rgb /= 1.0 + 0.4 * max(0.0, peak - 1.30);
  return vec4f(rgb * vec3f(1.08,1.23,1.04), a);

}
fn bloomMantle(u: f32, v: f32, seed: f32, scroll: f32, gain: f32, charge: f32, tint: vec3f,
  f1: texture_2d<f32>, f2: texture_2d<f32>, rep: sampler) -> vec4f {
  var twist: f32 = sin(9.6 * u - scroll * 2.3 + seed) + 0.38 * sin(18.7 * u - scroll * 3.1 + seed * 5.1);
  var along: f32 = u * 1.41 + seed * 0.71 - scroll * 0.31;
  var roll: f32 = v + twist * 0.22;
  var vapor: f32 = bloomValue(textureSampleLevel(f2, rep, vec2f(along, 0.5 + roll * 0.32), 0));
  var fold: f32 = roll + (vapor - 0.22) * 0.21;
  var current: f32 = bloomValue(textureSampleLevel(f1, rep, vec2f(along * 0.76 - scroll * 0.12, saturate(0.5 + fold * 0.34)), 0));
  var mist: f32 = bloomValue(textureSampleLevel(f2, rep, vec2f(along * 1.73 + scroll * 0.24, 0.5 - fold * 0.23), 0));
  var envelope: f32 = smoothstep(0.0, 0.21, u) * (1.0 - smoothstep(0.72, 1.0, u)) * (1.0 - smoothstep(0.52, 1.0, abs(v)));
  var silk: f32 = exp2(-3.1 * fold * fold);
  var shine: f32 = 0.5 + 0.5 * sin(14.0 * u - 3.9 * scroll + seed + fold * 3.7);
  var base: f32 = silk * (0.043 + 0.27 * current + 0.51 * vapor + 0.29 * mist);
  var strand: f32 = 4.7 * roll + 0.21 * twist + 0.35 * sin(7.0 * u + seed - scroll) + seed;
  var strands: f32 = bloomTrace(fract(strand) - 0.5, 0.035, fwidth(strand));
  var coreDist: f32 = roll - 0.16 * sin(6.1 * u + seed - 1.6 * scroll);
  var lineLight: f32 = bloomTrace(coreDist, 0.014, fwidth(coreDist));
  var weave: f32 = (0.19 + 0.81 * shine) * (0.27 + current * 0.52 + mist * 0.78);
  var thread: f32 = strands * weave * (0.35 + 0.34 * charge) + lineLight * (0.13 + 0.45 * weave);
  var color: vec3f = tint * base * (0.84 + 0.89 * shine);

  var pearl: f32 = smoothstep(.33,.91,shine*.64+current*.38+.25*mist);
  var braid: f32 = exp2(-44.*coreDist*coreDist)*(.25+pearl+.35*weave);
  color += vec3f(1.51,.21,.65)*braid + vec3f(1.82,.85,.69)*lineLight*(.48+pearl);
  color += vec3f(.47,.049,.24)*silk*(.27+.53*current+.21*shine);
  color += vec3f(0.14, 0.035, 0.26) * (vapor + mist) * silk;
  color += mix(vec3f(0.93, 0.15, 0.52), vec3f(1.22, 0.53, 0.68), shine) * thread;

  var mask: f32 = gain * envelope;
  color *= vec3f(.82,.91,.76) + vec3f(.24,.32,.22)*smoothstep(.45,1.6,color.r*mask);
  return vec4f(color * mask, saturate(mask * (0.41 * base + 0.21 * thread)));
}
`
