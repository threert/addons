import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  Fn,
  positionGeometry,
  uniform,
  varyingProperty,
  vec3,
  wgslFn,
} from 'three/tsl'
import { common } from './constants.ts'
import type { Timeline } from './constants.ts'

function streamlines() {
  const state = new Int32Array(56)
  const max = 2147483647
  let mj = 161803398 - 7359,
    mk = 1
  state[55] = mj
  for (let i = 1; i < 55; i++) {
    const k = (21 * i) % 55
    state[k] = mk
    mk = mj - mk
    if (mk < 0) mk += max
    mj = state[k]
  }
  for (let k = 1; k < 5; k++) {
    for (let i = 1; i < 56; i++) {
      state[i] -= state[1 + ((i + 30) % 55)]
      if (state[i] < 0) state[i] += max
    }
  }
  let n = 0,
    m = 21
  function random() {
    if (++n >= 56) n = 1
    if (++m >= 56) m = 1
    let v = state[n] - state[m]
    if (v === max) v--
    if (v < 0) v += max
    state[n] = v
    return v / max
  }
  const count = 2020
  const p = new Float32Array(12 * count)
  const seeds = new Float32Array(16 * count)
  const triangles = new Uint16Array(6 * count)
  for (let i = 0; i < count; i++) {
    const seed = [random(), random(), random(), random()]
    const lane =
      i < 390 ? 0 : i < 845 ? 1 : i < 1576 ? 2 : i < 1752 ? 3 : i < 1864 ? 4 + Math.floor((i - 1752) / 28) : 8
    const k = i * 4
    for (let j = 0; j < 4; j++) {
      p.set([j % 2, Math.floor(j / 2), lane], 3 * (k + j))
      seeds.set(seed, 4 * (k + j))
    }
    triangles.set([k, k + 1, k + 2, k + 2, k + 1, k + 3], i * 6)
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.BufferAttribute(p, 3))
  geo.setAttribute('vesperSeed', new T.BufferAttribute(seeds, 4))
  geo.setIndex(new T.BufferAttribute(triangles, 1))
  geo.boundingSphere = new T.Sphere(new T.Vector3(0, 17, 0), 43)
  return geo
}

const vertex = /* wgsl */ `
fn stream(p:vec3f,seed:vec4f,t:f32,cam:vec3f,art:vec3f,h0:vec4f,h1:vec4f,h2:vec4f,h3:vec4f) -> mat3x3f {
  let age=t-1.68;
  let a=seed.x*6.283;
  var fade=0.;
  var q=vec3f(0.);
  var vel=vec3f(0.);
  var heat=seed.z;
  var chip=p.z>2.5;
  if(p.z<.5) {
    let u=fract(seed.y+t*(.31+.14*seed.z));
    let r=4.+(1.-u)*15.;
    q=orbit(a+u*5.3,24.1+.17*r+1.5*cos(a+u*8.),r,t);
    vel=orbit(a+(u+.01)*5.3,24.1+.17*(r-.15)+1.5*cos(a+(u+.01)*8.),r-.15,t+.025)-q;
    fade=smoothstep(.22,1.09,t)*(1.-smoothstep(1.23,2.74,t))*sin(u*3.14159);
  } else if(p.z<1.5) {
    let s=clamp(age-.15*seed.z,0.,1.26);
    let e=exp(-s*2.45);
    let span=5.+12.*seed.y;
    let h=.24+s*(4.+14.*seed.z-13.*s);
    let r=1.+(1.-e)*span;
    let sn=sin(a+s*.68);
    let cs=cos(a+s*.68);
    q=vec3f(cs*r,h,sn*r);
    vel=vec3f(cs,0.,sn)*(2.45*e*span)+vec3f(-sn*r*.68,4.+14.*seed.z-26.*s,cs*r*.68);
    fade=smoothstep(0.,.055,s)*(1.-smoothstep(.37,1.25,s))*smoothstep(.24,.64,h);
  } else if(p.z<3.5) {
    let speed=select(.46+.18*seed.z,.39+.11*seed.z,chip);
    let u=fract(seed.y+age*speed);
    q=liftPath(seed,t,u,chip,art);
    vel=liftPath(seed,t+.015,u+.015*speed,chip,art)-q;
    fade=smoothstep(.07,.51,age)*(1.-smoothstep(5.17,6.79,age))*smoothstep(0.,.13,u)*(1.-smoothstep(.72,1.,u));
    fade*=smoothstep(q.y-3.,q.y+2.,(age-.13)*43.);
  } else if(p.z>7.5) {
    let y0=3.+seed.y*21.;
    let s=clamp(t-1.14-.54*(1.-y0/25.),0.,.42);
    q=shedPath(seed,y0,s);
    vel=shedPath(seed,y0,s+.012)-q;
    fade=smoothstep(0.,.052,s)*(1.-smoothstep(.11,.28+.12*seed.w,s))*smoothstep(.55,1.87,q.y);
    heat=.068+.31*seed.z;
    chip=false;
  } else {
    // Four slots, each re-used after the previous gust has expired.
    let hit=array<vec4f,4>(h0,h1,h2,h3)[u32(p.z)-4u];
    let s=clamp(t-hit.w,0.,1.4);
    q=blow(hit,seed,s,t,art);
    vel=blow(hit,seed,s+.015,t+.015,art)-q;
    fade=step(.01,hit.w)*smoothstep(0.,.056,s)*(1.-smoothstep(.53,1.35,s));
    chip=seed.w<.65;
    heat=1.-saturate(s*1.61);
  }
  let signZ=vec3f(1.,1.,-1.);
  let eye=cam*signZ-q;
  fade*=smoothstep(1.6,5.,length(eye));
  if(p.z>1.5) {
    let arm=q.xz-select(axis(q.y,t),dropPath(q.y),p.z>7.5);
    let facing=dot(arm,eye.xz+q.xz)/max(.01,length(arm)*length(eye.xz+q.xz));
    fade*=mix(.12,1.,smoothstep(-.81,-.04,facing));
  }
  var side=unit(cross(vel,eye));
  var along=unit(vel);
  var radius=.016+.046*seed.x*seed.x;
  var span=.071+seed.z*seed.z*.38;
  if(p.z>7.5) {
    radius=.032+.048*seed.w;
    span=.32+.97*seed.z*seed.z;
  }
  let roll=seed.y*60.+t*(5.+seed.z*6.);
  if(chip) {
    let sn=sin(roll);
    let cs=cos(roll);
    let face=unit(cross(eye,side));
    along=cs*face+sn*side;
    side=cs*side-sn*face;
    radius=(.04+.095*seed.x*seed.x)*(.54+.42*abs(sn));
    span=.105+seed.z*.27;
  }
  let lift=p.z>.5 && p.z<7.5;
  let footprint=select(select(1.03,1.27,lift),1.,chip)*select(art.z,1.,chip);
  let local=q+footprint*(side*((p.y*2.-1.)*radius)+along*((p.x-.5)*span));
  let uv=vec3f(p.xy*2.-1.,fade);
  let blink=(.37+1.48*seed.y)*(.74+.26*sin(seed.x*230.+t*17.))*select(.81,1.26,lift);
  let kind=vec3f(heat,select(0.,1.,chip),select(blink,.5+.5*sin(roll),chip));
  return mat3x3f(local*signZ,uv,kind);
}
${common}
fn unit(x:vec3f) -> vec3f {return x*inverseSqrt(max(dot(x,x),1e-16));}
fn orbit(a:f32,h:f32,r:f32,t:f32) -> vec3f {
  let q=axis(h,t)+vec2f(cos(a),sin(a))*r;
  return vec3f(q.x,h,q.y);
}
fn shedPath(seed:vec4f,y0:f32,s:f32) -> vec3f {
  let h=y0+1.61-s*(14.+14.*seed.z+9.*s);
  let a=seed.x*6.283+s*(4.86+seed.y*3.28);
  let r=1.22+seed.w*.79+s*(1.32+seed.w*4.11);
  let q=dropPath(h)+r*vec2f(cos(a),sin(a));
  return vec3f(q.x,h,q.y);
}
fn liftPath(seed:vec4f,t:f32,u:f32,chip:bool,art:vec3f) -> vec3f {
  let pull=smoothstep(0.,.47,u);
  let loft=smoothstep(.25,1.,u);
  let h=.19+u*(2.4+u*select(27.5,15.,chip))+seed.w*u*2.1;
  var r=mix(7.6+seed.w*3.2,2.2+seed.w*2.36,pull)+loft*select(6.7,3.8,chip);
  r+=.44*sin(12.*u+seed.y*15.);
  let speed=select(.46+.18*seed.z,.39+.11*seed.z,chip);
  let wind=windClock(t)*art.y;
  var a=seed.x*6.283+wind*.38+u*select(7.9,6.1,chip)+pull*1.14+seed.z*2.4*u;
  a+=(wind-t)*speed*(select(7.9,6.1,chip)+seed.z*2.4+.93);
  return orbit(a,h,r*art.x,t);
}
fn blow(hit:vec4f,seed:vec4f,s:f32,t:f32,art:vec3f) -> vec3f {
  let h=hit.y+s*(5.5+seed.z*8.6-3.4*s);
  let a=atan2(hit.z,hit.x+.00001)+(windClock(hit.w+s)-windClock(hit.w))*art.y*(2.85+2.35*seed.w+(.5-seed.x)*1.15);
  let r=2.65+(1.-exp(-4.6*s))*(1.8+seed.y*3.6)-s*1.96;
  let q=orbit(a,h,r+(r-2.65)*(art.x-1.),t);
  let off=axis(hit.y,hit.w)*(1.-smoothstep(0.,.48,s));
  return q-vec3f(off.x,0.,off.y);
}
`

const fragment = /* wgsl */ `
fn cinder(st:vec3f,kind:vec3f) -> vec4f {
  let q=st.xy;
  if(kind.y>.5) {
    let edge=max(abs(q.x+.18*q.y),abs(q.y-.15*q.x)+.24*abs(q.x));
    let alpha=(1.-smoothstep(.66,.99,edge))*st.z*.87;
    var rock=vec3f(.009,.01,.016)+vec3f(.051,.054,.067)*kind.z;
    rock+=vec3f(.78,.097,.03)*smoothstep(.41,.88,q.y-.27*q.x)*(.18+kind.x*kind.x);
    return vec4f(rock*alpha,alpha);
  }
  let c=mix(vec3f(2.4,.062,.014),vec3f(4.,1.08,.18),kind.x*kind.x);
  // Preserve the hot subpixel glints through the stage's FXAA and grade.
  let glint=c*vec3f(1.37,1.73,1.32)+vec3f(0.,.26,.21)*c.r;
  return vec4f(glint*exp2(-5.8*dot(q,q))*st.z*kind.z,0.);
}
`

export function createMotes(
  mat: T.MeshBasicNodeMaterial,
  time: T.Node<'float'>,
  centre: T.Node<'vec3'>,
  timing: Timeline,
) {
  mat.side = T.DoubleSide
  mat.forceSinglePass = true
  const st = varyingProperty('vec3', 'cinderUV')
  const kind = varyingProperty('vec3', 'cinderKind')
  const point = wgslFn(vertex)
  const { funnelRadius, windSpeed, cinderSize } = timing.art
  const art = uniform(new T.Vector3(funnelRadius, windSpeed, cinderSize))
  const slots = Array.from({ length: 4 }, () => uniform(new T.Vector4(0, 0, 0, 0)))
  mat.positionNode = Fn(() => {
    const data = (
      point({
        p: positionGeometry,
        seed: attribute('vesperSeed', 'vec4'),
        t: time,
        cam: cameraPosition.sub(centre),
        art,
        h0: slots[0],
        h1: slots[1],
        h2: slots[2],
        h3: slots[3],
      }) as T.Node<'mat3'>
    ).toVar()
    st.assign(data.mul(vec3(0, 1, 0)))
    kind.assign(data.mul(vec3(0, 0, 1)))
    return data.mul(vec3(1, 0, 0))
  })()
  mat.fragmentNode = wgslFn(fragment)({ st, kind })
  const mesh = new T.Mesh(streamlines(), mat)
  mesh.name = 'Vesper | cinders'
  mesh.renderOrder = 41
  return {
    mesh,
    draw(t: number) {
      for (const slot of slots) slot.value.set(0, 0, 0, 0)
      for (const hit of timing.hits) {
        if (hit.t > t) break
        slots[hit.i % 4].value.set(hit.x, hit.y, hit.z, hit.t)
      }
    },
  }
}
