import * as T from 'three/webgpu'
import {
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  positionLocal,
  screenUV,
  uniform,
  vec4,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import { makeLandmark } from './landmark.ts'
import type { Frame, Host } from '../../stage/cast.ts'

// SC/Post/Scan runs between opaque geometry and particles. Its two grids are
// evaluated in the original (+Z forward) scene space reconstructed from depth.
const scan = wgslFn(`
fn scPostScan(source: texture_2d<f32>, bilinear: sampler, zTex: texture_depth_2d, st: vec2f,
              invProj: mat4x4f, eye: mat4x4f, params: vec4f, sweep: f32,
              marksA: mat4x4f, marksB: mat4x4f, gridGain: f32) -> vec4f {
    let strength = params.x;
    let clock = params.y;
    let jump = params.z * .36;
    let resolution = vec2f(textureDimensions(source));
    let resScale = resolution.y / 1080.;
    let original = textureSampleLevel(source, bilinear, st, 0.).rgb;
    let uv0 = vec2f(st.x, 1. - st.y);
    let pixel = uv0 * resolution;
    let block = max(26. * resScale, 2.);
    let tick = floor(clock * 22.);
    var coord = uv0;
    var src = original;
    if (jump > .001) {
        let slab = floor(pixel.y / block);
        let rs = scNoise(vec2f(slab, tick * 1.37));
        let slabOn = step(1.-jump*.85, scNoise(vec2f(slab*3.1+5.,tick)));
        coord.x += (rs-.5)*.24*jump*slabOn;
        let level = floor(3.*scNoise(floor(pixel / (block*vec2f(8.,4.))) + vec2f(tick*.71)));
        let size = block * vec2f(2.,1.) * exp2(level);
        let cell = floor(coord*resolution/size);
        let cellOn = step(1.-jump, scNoise(cell + vec2f(tick*13.7 + level*9.)));
        let mosaic = (cell+vec2f(.5))*size/resolution;
        let offset = vec2f(scNoise(cell.yx + vec2f(tick)),scNoise(cell + vec2f(3.3+tick))) - vec2f(.5);
        coord = mix(coord, mosaic+offset * (.12*jump) * vec2f(1.,.6), cellOn);
        let col = floor(pixel.x/(block*1.5));
        let smear = step(1. - jump*.35, scNoise(vec2f(col, tick*2.3)));
        let row = (floor(coord.y*resolution.y/(block*5.))+.5)*block*5./resolution.y;
        coord.y = mix(coord.y, row+(scNoise(vec2f(col,tick))-.5)*.24*jump, smear*.8);
        coord = saturate(coord);
        let split = vec2f(.008*jump,0.);
        let sampleUV = vec2f(coord.x,1.-coord.y);
        src = vec3f(textureSampleLevel(source,bilinear,sampleUV+split,0.).r,
                    textureSampleLevel(source,bilinear,sampleUV,0.).g,
                    textureSampleLevel(source,bilinear,sampleUV-split,0.).b);
    }
    let zUV = vec2f(coord.x,1.-coord.y);
    let raw = scRaw(zTex,zUV,resolution);
    let reversed = invProj[2][3] > 0.;
    let sky = select(raw >= .99999, raw <= .00001, reversed);
    let view = invProj * vec4f(coord * 2. - vec2f(1.), raw, 1.);
    let pos = (eye * vec4f(view.xyz/max(view.w,1.e-8), 1.)).xyz;
    let hand = vec3f(1.,1.,-1.);
    let p = pos*hand;
    let ray = p-eye[3].xyz*hand;
    let dist = length(ray);
    let dir = ray / max(dist, 1.e-4);
    let pixelAngle = 2.*abs(invProj[1][1])/resolution.y;
    let delta = st.y - sweep;
    let core = exp(-delta*delta/(.00155*.00155));
    let glow = exp(-abs(delta)/.035);
    let tail = select(0., saturate(1.+delta/.28), delta < 0.);
    let trail = tail*tail;
    let px = max(.91*resScale, .501);
    let o = vec2f(px)/resolution;
    let lin = vec2f(invProj[2][3],invProj[3][3]);
    let z0 = view.w;
    let z1 = scRaw(zTex,zUV+o,resolution)*lin.x + lin.y;
    let z2 = scRaw(zTex,zUV+vec2f(-o.x,o.y),resolution)*lin.x + lin.y;
    let z3 = scRaw(zTex,zUV-o,resolution)*lin.x + lin.y;
    let z4 = scRaw(zTex,zUV+vec2f(o.x,-o.y),resolution)*lin.x + lin.y;
    let zm = max(max(max(z1,z2),max(z3,z4)), max(z0,1.e-7));
    let foot = zm * max(px*pixelAngle,1.e-6);
    let crease = (abs(z1+z3-2.*z0)+abs(z2+z4-2.*z0))/foot;
    let jump2 = (abs(z1-z3)+abs(z2-z4))/foot;
    var edge = saturate(smoothstep(.42,1.26,crease) + smoothstep(5.,10.,jump2)*step(.21,crease));
    let nearest = 1./zm;
    let fade = saturate(nearest/6.3);
    edge *= (.85*saturate(1.-nearest/320.)+.15)*fade*fade;

    let footprint = fwidth(p);
    let n = normalize(cross(dpdy(p),dpdx(p))+vec3f(1.e-9));
    let weights = n*n*n*n;
    let tw = weights / dot(weights,vec3f(1.));
    var fine = 0.;
    if (!sky && dist < 139.5) {
        fine = tw.x * scSurface(p.yz,footprint.yz,clock) +
               tw.y * scSurface(p.xz,footprint.xz,clock) +
               tw.z * scSurface(p.xy,footprint.xy,clock);
        fine *= saturate(1.-dist/139.5)*smoothstep(2.9,5.4,dist)*(1.-saturate(jump*1.5));
    }

    let origin = eye[3].xyz*hand-vec3f(14.,.06,14.);
    // The source capture carries the lattice through the reflecting water and
    // distant rocks. The nearby actor still masks the field and catches its rim.
    let wet = 1.-smoothstep(.025,.24,abs(p.y));
    let close = (1.-smoothstep(6.,13.,dist))*(1.-wet);
    let occl = select(1.e6,dist-.05,!sky && close>.5);
    let lattice = max(scLattice(origin,dir,occl,pixelAngle,clock),
                  max(scLattice(origin.yzx,dir.yzx,occl,pixelAngle,clock),
                      scLattice(origin.zxy,dir.zxy,occl,pixelAngle,clock)));

    var exempt = 0.;
    if (!sky) {
        for (var i=0; i<4; i++) {
            let a = marksA[i];
            let b = marksB[i];
            exempt = max(exempt, max(a.w*(1.-smoothstep(3.15,4.2,distance(a.xyz,pos))),
                                     b.w*(1.-smoothstep(3.15,4.2,distance(b.xyz,pos)))));
        }
    }

    let lum = dot(src,vec3f(.2126,.7152,.0722))*1.35;
    let gray = pow(saturate(lum),1.15);
    let shadow = vec3f(.010,.045,.16);
    let mid = vec3f(.035,.19,.55);
    let high = vec3f(.36,.68,1.);
    var graded = select(mix(mid,high,gray*2.-1.),mix(shadow,mid,gray*2.),gray<.5);
    graded *= vec3f(.47,.79,.60);
    graded += vec3f(.063,.31,.44)*min(1.55,lum)+clamp(lum-1.,0.,1.7)*high*.58;
    graded = mix(graded,src*1.35*(mid+vec3f(.6)),.22);
    // The shared stage grades each channel separately. Match the cold near-
    // black floor and preserve the pale highlights of the scan palette.
    let exposure = mix(vec3f(.84,.80,.72),vec3f(1.12,1.04,.99),smoothstep(.05,.34,gray));
    var rgb = mix(src,graded*exposure,.92*strength);
    rgb = mix(rgb,src*1.7,exempt*.9*strength);
    let gap = max(abs(z1-z3),abs(z2-z4))/max(zm,1.e-6);
    let silhouette = smoothstep(.045,.21,gap);
    let crowd = saturate(1.-.5*fwidth(z0)/max(foot,.00001));
    let response = (.14+.24*smoothstep(1.2,6.,jump2)+.62*silhouette)*mix(.63,1.,max(crowd,silhouette));
    let run = .5+.5*sin(dot(p,vec3f(3.4,5.5,4.1))-clock*6.);
    let echo = smoothstep(.91,.99,run)*saturate(1.-dist*.012);
    let contour = edge*response*(.012+.72*(1.-smoothstep(5.2,9.,nearest)))*(.74+echo*.66+trail*1.36);
    let ice = vec3f(.45,.85,1.)*.95*vec3f(.26,.74,1.04);
    var add = mix(ice,vec3f(1.,.42,.08)*2.6*.24,exempt)*contour;
    add += vec3f(.25,.65,1.) * params.w * vec3f(.49,1.15,1.55)*fine*(.035+.16*close)*(1.+trail*3.66)*(1.-exempt);
    add += (vec3f(.54,.78,.94)*.7*lattice.x + vec3f(.87,.95,1.)*1.27*lattice.y)*gridGain;
    let dx = fract(uv0.x*83.);
    let ticks = (1.-smoothstep(.03,.12,abs(dx-.5)))*exp(-abs(delta)*103.);
    let edgeBar = exp(-abs(delta+.015)*1540.)*step(.45,dx);
    let beam = vec3f(.55,.9,1.)*3.2;
    add += beam*vec3f(.72,.85,.83)*(core*.60+glow*.137+ticks*.36+edgeBar*.42);
    rgb += add*strength;
    let vig = smoothstep(.55,1.4,length((uv0-vec2f(.5))*2.));
    rgb = mix(rgb,rgb*vec3f(.10,.22,.5),vig*.55*strength);
    let sl = .5+.5*sin(pixel.y*3.14159265/max(3.*resScale,1.));
    rgb *= 1.-.026*sl*strength;
    rgb += vec3f((scNoise(pixel+vec2f(fract(clock)*71.))-.5)*.008*strength);
    if (jump > .001) {
        let fl = step(1.-jump*.12, scNoise(floor(pixel/(vec2f(3.,1.)*block))+vec2f(tick*5.1)));
        rgb += beam*(.12*fl*strength);
    }
    return vec4f(mix(original,max(rgb,vec3f(0.)),saturate(strength*4.)),1.);
}

fn scNoise(p: vec2f) -> f32 {
    var v = fract(p.xyx*.1031);
    v += vec3f(dot(v,v.yzx+vec3f(33.33)));
    return fract((v.x+v.y)*v.z);
}

fn scRaw(tex: texture_depth_2d, uv: vec2f, size: vec2f) -> f32 {
    return textureLoad(tex,vec2i(clamp(uv*size,vec2f(0.),size-vec2f(1.))),0);
}

fn scSurface(q: vec2f, footprint: vec2f, clock: f32) -> f32 {
    let uv = q/1.5;
    let px = max(footprint/1.5,vec2f(.0001));
    let d = abs(fract(uv+vec2f(.5))-vec2f(.5))/px;
    let l = (vec2f(1.)-smoothstep(vec2f(.12),vec2f(.97),d))*(vec2f(1.)-smoothstep(vec2f(.048),vec2f(.23),px));
    let signal = fract(uv.yx*.11+floor(uv+vec2f(.5))*vec2f(.452,.317)-clock*vec2f(.64,.49));
    let tracer = exp2(-signal*51.);
    let ink = l*(vec2f(.31)+1.35*tracer)*min(vec2f(1.),vec2f(.41)+vec2f(.035)/max(footprint,vec2f(.0001)));
    let pin = exp2(-dot(d,d)*.66)*(1.-smoothstep(.036,.12,max(px.x,px.y)));
    return max(ink.x,ink.y) + pin*(.62+2.1*max(tracer.x,tracer.y));
}

fn scLattice(o: vec3f, d: vec3f, occl: f32, pixelAngle: f32, clock: f32) -> vec2f {
    var result = vec2f(0.);
    if (abs(d.x) < .0001) { return result; }
    let base = floor(o.x/28.);
    let lb = vec2f(d.x*d.x)+d.yz*d.yz;
    let scale = abs(d.x)*inverseSqrt(lb);
    for (var k=0; k<9; k++) {
        let plane = (base+select(-f32(k),f32(k)+1.,d.x>0.))*28.;
        let t = (plane-o.x)/d.x;
        if (t > 190.) { break; }
        let p = o+d*t;
        let dc = round(p.yz/28.)*28.-p.yz;
        let dist = abs(dc)*scale;
        let tt = vec2f(t)+dc*d.yz/lb;
        let px = max(tt,vec2f(.000001))*pixelAngle;
        let w = max(vec2f(.025),px*.6);
        let core = (vec2f(1.)-smoothstep(w,w+px,dist))*saturate(vec2f(.025)/w);
        let glow = exp(-dist/max(vec2f(.4),px*2.))*.05;
        let seen = step(vec2f(0.),tt)*step(tt,vec2f(occl))*saturate(vec2f(1.)-tt/190.);
        let phase = fract(p.zy/112.-clock*vec2f(.42,.28)+vec2f(plane*.177));
        let packet = exp2(-phase*53.);
        let line = (core*(vec2f(.23)+2.6*packet)+glow*.58)*seen*seen;
        result.x = max(result.x,max(line.x,line.y));

        let along = dot(dc,d.yz);
        let dn = sqrt(max(dot(dc,dc)-along*along,0.));
        let tn = t+along;
        let radius = max(.2,tn*pixelAngle*1.6);
        let node = exp(-dn*dn/(radius*radius))+.35*exp(-dn/(radius*2.5));
        let ns = step(0.,tn)*step(tn,occl)*saturate(1.-tn/190.);
        result.y = max(result.y, node*ns*(.6+.4*sin(dot(round(p/28.),vec3f(1.4,2.1,3.7))-clock*4.8)));
    }
    return result;
}
`)

const sat = (x: number) => Math.max(0, Math.min(1, x))
const smooth = (x: number) => sat(x) ** 2 * (3 - 2 * sat(x))

export function scanFilter(h: Host) {
  const strength = h.params.scanStrength ?? 1
  const jump = h.params.glitchAmount ?? 1
  const grid = h.params.gridIntensity ?? 1
  const rate = h.params.sweepRate ?? 1
  const src = viewportTexture()
  const depth = viewportTexture(screenUV, null, new T.DepthTexture(1, 1))
  const params = uniform(new T.Vector4())
  const sweep = uniform(-1)
  const landmark = makeLandmark(h, params, sweep, src.rgb)
  const marksA = uniform(new T.Matrix4())
  const marksB = uniform(new T.Matrix4())
  const material = new T.NodeMaterial()
  material.name = 'Scan • opaque depth and colour'
  material.transparent = true
  material.depthTest = material.depthWrite = material.fog = false
  material.blending = T.NoBlending
  material.vertexNode = vec4(positionLocal.xy, 0, 1)
  material.fragmentNode = scan(
    src,
    src,
    depth,
    screenUV,
    cameraProjectionMatrixInverse,
    cameraWorldMatrix,
    params,
    sweep,
    marksA,
    marksB,
    uniform(grid),
  )
  const screen = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  screen.frustumCulled = false
  screen.layers.set(2)
  screen.renderOrder = -85
  screen.name = 'Scan | Before transparents'
  h.root.add(screen)
  const sample0 = h.samples.find(s => s.marks.sweep)
  const timeBias = sample0 ? sample0.marks.sweep.x - sample0.t : 0
  return {
    src,
    depth,
    draw(f: Frame, marks: readonly T.Vector3[]) {
      const stamp = f.marks.sweep
      const dt = f.t - h.at(f.t).t
      const age = stamp ? stamp.x + dt : f.t + timeBias
      // Release fires during Update. LateUpdate advances the exit clock
      // on that same tick, including when t rounds just below release.
      const leave = f.t + 1e-6 >= h.release ? sat((f.t - h.release + 1 / 60) / 0.45) : 0
      const weight = smooth(age / 0.22) * smooth(1 - leave) * strength
      screen.visible = weight > 0.0005 && f.t >= 0
      landmark?.setVisible(screen.visible)
      if (!screen.visible) return
      const k = age / 0.34
      const glitch = Math.max(0.9 * sat(k / 0.15) * sat((1 - k) / 0.35), 0.18 * Math.sin(leave * Math.PI))
      const intro = 1 - smooth((age - 0.17) / 1.1)
      params.value.set(weight, age, glitch * jump, 0.16 * (1 + 1.65 * intro) * grid)
      // Alter only the scanning line. Keep target locks and release on
      // the recording's clock, and keep the pause between passes.
      const speed = 0.75 * rate
      const line = -0.09 + ((age - 0.32) % (1.18 / speed + 0.9)) * speed
      sweep.value =
        rate === 1 && stamp && stamp.y >= -0.09 && stamp.y <= 1.09
          ? stamp.y + dt * 0.75
          : age < 0.32
            ? -1
            : line <= 1.09
              ? line
              : 2
      for (let i = 0; i < 8; i++) {
        const m = marks[i],
          dst = (i < 4 ? marksA : marksB).value.elements,
          off = (i % 4) * 4
        if (m) m.toArray(dst, off)
        dst[off + 3] = m ? 1 : 0
      }
    },
    dispose() {
      landmark?.dispose()
      screen.removeFromParent()
      screen.geometry.dispose()
      material.dispose()
      src.value.dispose()
      depth.value.dispose()
    },
  }
}
