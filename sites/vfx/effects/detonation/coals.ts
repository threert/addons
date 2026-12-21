import * as T from 'three/webgpu'
import type { Footprints } from './terrain.ts'
import {
  attribute,
  cameraPosition,
  positionWorld,
  positionView,
  screenCoordinate,
  texture,
  texture3D,
  uniform,
  uv,
  wgslFn,
} from 'three/tsl'
import {
  curve,
  mesh,
  random,
  sat,
  sceneDepth,
  smooth,
  surface,
  type Draw,
  type Maps,
  type Timeline,
} from './core.ts'

const warp = `
fn fracture(sc:vec2f) -> vec2f {
  return vec2f(sin(dot(sc,vec2f(61.,93.))+2.*sin(sc.y*48.)),cos(dot(sc,vec2f(-73.,55.))+.71*sin(sc.x*97.)));
}`

const scarProgram = wgslFn(`
fn explosionScar(sc:vec2f, art:texture_2d<f32>, sam:sampler, age:vec2f, cliff:f32)->vec4f {
  let c=sc*2.-vec2f(1.);
  let flow=fracture(sc);
  let t=textureSample(art,sam,sc+flow*.0085).rgb;
  let fleck=textureSample(art,sam,fract(sc*6.31+.071*flow)).rgb;
  let heat=age.x;
  let alpha=age.y*step(length(c),1.)*cliff;
  let coal=1.-smoothstep(.47,.94,length(c)+.08*(fleck.g-.5));
  let soot=t.g*.9*alpha*(.32+.38*fleck.g+coal*(.15+.13*(1.-saturate(heat))));
  let live=smoothstep(0.,.3,heat+t.b*.85-.85);
  let lit=saturate(t.r*.94)*live*(.24+.54*fleck.g+.22*fleck.r);
  let temp=lit*saturate(.35+heat*.8);
  let dark=vec3f(.6,.05,.02);
  var col=mix(dark,vec3f(2.,.55,.05),smoothstep(.2,.6,temp));
  col=mix(col,vec3f(2.6,1.9,.7),smoothstep(.75,1.,temp));
  var rgb=col*lit*alpha*vec3f(.74,.39,.21);
  let thread=smoothstep(.25,.84,t.r)*smoothstep(.16,.76,fleck.g+.48*fleck.r);
  let ember=smoothstep(.025,.34,heat+.57*t.b-.68)*(1.-smoothstep(.9,1.12,heat));
  rgb+=vec3f(.88,.108,.006)*thread*ember*alpha;
  rgb+=dark*t.b*saturate(heat-.45)*.8*soot;
  rgb+=vec3f(.021,.014,.009)*coal*soot*fleck.g*(1.-saturate(heat));
  // Preserve the cooler filaments across the stage's HDR grade.
  let light=rgb*vec3f(1.22,1.42,1.28)+rgb.r*vec3f(0.,.042,.059);
  return vec4f(light,soot);
}
${warp}`)

const coalProgram = wgslFn(`
fn coalFront(
  ws:vec3f, eye:vec3f, pixel:vec2f, eyeDepth:f32, wallDepth:f32, anchor:vec3f,
  offset:vec3f, shape:vec4f, tilt:vec2f, age:f32, field:texture_3d<f32>, sam:sampler, art:texture_2d<f32>, ink:sampler
) -> vec4f {
  let flip=vec3f(1.,1.,-1.);
  let foot=anchor+offset;
  let delta=(ws-eye)*flip;
  var dir=normalize(delta);
  var cam=eye*flip-foot;
  // Undo the shear of the proxy without changing the length of a ray step.
  dir.y-=dot(dir.xz,tilt);
  cam.y-=dot(cam.xz,tilt);
  let life=smoothstep(.79,1.68,age-.47*shape.z)*(1.-smoothstep(3.73,7.21,age-2.61*shape.w));
  let scale=vec2f(.74+.26*life,.33+.67*life);
  let extent=shape.xyx*scale.xyx;
  let inv=vec3f(1.)/(dir+vec3f(1.e-7));
  let nearB=(vec3f(-extent.x,0.,-extent.z)-cam)*inv;
  let farB=(extent-cam)*inv;
  let a=min(nearB,farB);
  let b=max(nearB,farB);
  let entry=max(.08,max(a.x,max(a.y,a.z)));
  let low=1.-smoothstep(.52,.76,shape.y/max(shape.x,.001));
  let opaque=wallDepth*length(delta)/max(.0001,eyeDepth);
  let slope=delta.y/length(delta);
  let grazing=(1.-smoothstep(.18,.32,abs(slope)))*smoothstep(24.,33.6,distance(eye.xz*flip.xz,anchor.xz));
  let clear=smoothstep(7.,12.,opaque)*(1.-smoothstep(2.9,4.5,eye.y+slope*opaque-.6*shape.y));
  let outside=clear*grazing*step(0.,eye.y);
  let lip=min(min(b.x,min(b.y,b.z)),(eye.y+.96)/max(.001,-slope));
  let wall=mix(opaque,max(opaque,lip),outside);
  let leave=min(min(b.x,min(b.y,b.z)),wall);
  let steps=select(21,12,low>.5);
  if(leave<=entry){return vec4f(0.);}
  let ds=(leave-entry)/f32(steps);
  let jitter=.36+.28*fract(52.9829189*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let seed=shape.zww*vec3f(.76,.49,.87);
  let t=age*(.86+.33*shape.w)+9.*shape.z;
  let gust=.61+.23*sin(4.61*t)+.15*sin(8.7*t+seed.y*13.);
  let wind=vec2f(.47+.158*sin(3.2*age+foot.z*.17),.08+.21*cos(2.4*age+foot.x*.23));
  let fuel=.63+.32*shape.z+.18*gust;
  let power=.51+.49*shape.w;
  var tr=1.;
  var light=vec3f(0.);
  for(var j=0;j<steps;j++){
    let d=entry+(f32(j)+jitter)*ds;
    let p=(cam+dir*d)/extent;
    let h=saturate(p.y);
    let rad=length(p.xz);
    let fade=(1.-smoothstep(.74,.98,rad))*(1.-smoothstep(.72,.986,h))*smoothstep(0.,.047,h)
             *smoothstep(0.,.135,wall-d)*smoothstep(.15,.89,d);
    if(fade<.001){continue;}
    let u=p.xz-wind*h*h*mix(1.,.32,low);
    let sc=(offset.xz+u*extent.x)*(.5/33.6)+vec2f(.5);
    let scar=textureSampleLevel(art,ink,sc+fracture(sc)*.0085,1.4).rgb;
    let seam=smoothstep(.07,.76,scar.r);
    let wick=mix(mix(.18+.82*seam,1.,smoothstep(.02,.52,h)),seam*(.54+.46*scar.b),low);
    if(wick<.015){continue;}
    let v=vec3f(u.x,.42*h-.336*t,u.y)*mix(vec3f(.74,1.,.74),vec3f(1.53,1.,1.53),low)+seed;
    let f=textureSampleLevel(field,sam,v*.81,0.).r-.51;
    let g=textureSampleLevel(field,sam,v*1.69+vec3f(f*.26,-.17*t,.23*f),0.).r-.51;
    let curl=textureSampleLevel(field,sam,v*3.29+vec3f(.21*g,.115*t,.21*f),0.).r-.51;
    let bend=u+vec2f(f,g)*(.28+.58*h)+vec2f(.089*sin(h*11.-t*7.9),.046*cos(h*8.-t*4.2))*h;
    let r=length(bend);
    let mixing=.51*f+.35*g+.19*curl;
    var flame=.443*fuel-r*.72-h*(.76-.203*gust)+mixing*.92;
    flame+=mix(.12*(seam-.58)*(1.-h),r*.54+.24*(seam-.65)-.18*h,low);
    let burn=smoothstep(-.15,.083,flame);
    let vapor=smoothstep(-.21,.03,flame+.19*h);
    let heart=smoothstep(.096,.397,flame-.085*h+.21*g);
    let base=exp2(-h*10.-rad*rad*mix(3.25,1.1,low))*seam;
    var lit=vec3f(.033,.025,.021)*vapor+vec3f(1.53,.104,.006)*burn*burn;
    lit+=vec3f(4.78,1.29,.069)*heart+vec3f(2.43,1.89,.43)*heart*heart*heart;
    lit+=vec3f(1.73,.234,.011)*base;
    lit*=power*(.38+.62*smoothstep(-.27,.24,mixing+.35*burn));
    lit=mix(lit,vec3f(1.7,.142,.008)*burn+vec3f(2.3,.59,.032)*heart+vec3f(1.4,.109,.004)*base,low);
    let density=(burn*.84+vapor*.42+.23*base)*fade*(.42+.58*life)*wick;
    let absorb=1.-exp2(-ds*density*mix(4.6/extent.x,2.7/extent.y,low));
    light+=lit*tr*absorb;
    tr*=1.-absorb;
    if(tr<.025){break;}
  }
  let radiance=light*vec3f(1.15,1.37,1.65)+light.r*vec3f(0.,.044,.058);
  return vec4f(radiance*life,(1.-tr)*life);
}
${warp}`)

// Junctions in the 512 x 512 scar mask before its static warp.
export const seams = [
  [161.5, 285.5],
  [146.5, 255.5],
  [128.5, 221.5],
  [149.5, 334.5],
  [194.5, 319.5],
  [204.5, 291.5],
  [219.5, 263.5],
  [253.5, 276.5],
  [282.5, 288.5],
  [303.5, 309.5],
  [280.5, 363.5],
  [328.5, 374.5],
  [332.5, 317.5],
  [358.5, 286.5],
  [333.5, 270.5],
  [372.5, 249.5],
  [376.5, 197.5],
  [332.5, 236.5],
  [285.5, 218.5],
  [264.5, 248.5],
  [242.5, 222.5],
  [262.5, 178.5],
  [216.5, 170.5],
  [177.5, 192.5],
  [294.5, 167.5],
  [319.5, 145.5],
  [350.5, 180.5],
  [314.5, 199.5],
  [149.5, 182.5],
  [213.5, 357.5],
  [192.5, 394.5],
  [122.5, 305.5],
  [168.5, 223.5],
  [270.5, 315.5],
]

export function coals(root: T.Object3D, tex: Maps, timing: Timeline, terrain: Footprints): Draw {
  const art = texture(tex.ExplosionScar)
  const field = texture3D(tex.pressure)
  const heat = uniform(new T.Vector2())
  const age = uniform(0)
  const cool = curve(0, 1.3, 0.1, 1, 0.5, 0.5, 1, 0.08)
  const carbon = surface(scarProgram(uv(), art, art, heat, attribute('cliff', 'float')))
  carbon.polygonOffset = true
  carbon.polygonOffsetFactor = carbon.polygonOffsetUnits = -1
  const scar = mesh(root, 'Scar', 2950, terrain.pit.geo, carbon)
  scar.rotation.x = -Math.PI / 2
  const origin = timing.target
  scar.position.y = 0.06 - origin.y
  const anchor = uniform(new T.Vector3(origin.x, 0, -origin.z))
  const mat = surface(
    coalProgram(
      positionWorld,
      cameraPosition,
      screenCoordinate,
      positionView.z.negate(),
      sceneDepth,
      anchor,
      attribute('ventOrigin', 'vec3'),
      attribute('ventShape', 'vec4'),
      attribute('ventSlope', 'vec2'),
      age,
      field,
      field,
      art,
      art,
    ),
    T.BackSide,
  )
  mat.depthTest = false
  const proxy = new T.BoxGeometry(2, 1, 2).translate(0, 0.5, 0)
  const offsets = new T.InstancedBufferAttribute(new Float32Array(seams.length * 3), 3)
  const tilts = new T.InstancedBufferAttribute(new Float32Array(seams.length * 2), 2)
  const shapes = new T.InstancedBufferAttribute(new Float32Array(seams.length * 4), 4)
  const rng = random(53577)
  const vents = seams.map(([x, z], i) => {
    const bias = rng(),
      spread = rng(),
      rise = rng(),
      width = rng()
    const tall = i % 12 === 0
    const mid = [1, 6, 10, 16, 22, 26].includes(i)
    const height =
      (tall ? 6.4 + rise * 3.6 : mid ? 2.1 + rise * 1.9 : 0.64 + rise * 0.84) *
      (0.91 + 0.18 * bias) *
      timing.art.ventHeight
    const reach =
      (tall ? 2.65 + width : mid ? 1.65 + width * 0.73 : 3.32 + width * 0.95) * (0.92 + 0.16 * spread)
    const u = rng(),
      v = rng()
    const dx = (x / 512 - 0.5) * 67.2,
      dz = (z / 512 - 0.5) * 67.2,
      dy = terrain.pit.height(dx, dz) - (tall ? 0.28 : 0.085)
    const tilt = terrain.pit.tilt(dx, dz)
    tilts.setXY(i, tilt.x, tilt.z)
    offsets.setXYZ(i, dx, dy, dz)
    shapes.setXYZW(i, reach, height, u, v)
    return { dx, dy, dz, reach, height, u, v, tilt }
  })
  proxy.setAttribute('ventOrigin', offsets)
  proxy.setAttribute('ventShape', shapes)
  proxy.setAttribute('ventSlope', tilts)
  const bed = new T.InstancedMesh(proxy, mat, vents.length)
  bed.position.y = -origin.y
  bed.name = 'Explosion / Burning seams'
  bed.frustumCulled = false
  bed.renderOrder = 3004
  bed.instanceMatrix.setUsage(T.DynamicDrawUsage)
  root.add(bed)
  const matrix = new T.Matrix4()
  return (_, clock) => {
    const t = clock.pit
    scar.visible = t >= 0 && t < 11
    if (scar.visible) heat.value.set(cool(t / 11), sat((11 - t) / 2))
    bed.visible = t >= 0.79 && t < 9.95
    if (!bed.visible) return
    age.value = t
    for (let i = 0; i < vents.length; i++) {
      const { dx, dy, dz, reach, height, u, v, tilt } = vents[i]
      const life = smooth(0.79, 1.68, t - 0.47 * u) * (1 - smooth(3.73, 7.21, t - 2.61 * v))
      const radius = life < 0.002 ? 0 : reach * (0.74 + 0.26 * life)
      matrix.makeScale(radius, height * (0.33 + 0.67 * life), radius)
      matrix.elements[1] = radius * tilt.x
      matrix.elements[9] = -radius * tilt.z
      matrix.setPosition(dx, dy, -dz)
      bed.setMatrixAt(i, matrix)
    }
    bed.instanceMatrix.needsUpdate = true
  }
}
