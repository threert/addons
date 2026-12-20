import type { Curve, EmitterProfile, Output } from '../../model.ts'
import { outputsOf } from '../../renderers/index.ts'
import { motionColumns } from '../../execution/pool-motion.ts'
import { number as literal, vector } from '../pool/ir.ts'

/** The launch basis includes the handedness flip. Conjugate local rotations
 * with that flip once, preserving the original socket's shear and reflection.
 * Two exact 16-bit halves avoid bit-casting a seed through a float NaN. */
export function launchPose(profile: EmitterProfile, sx: string, sy: string, sz: string) {
  // Full axes supersede the billboard widths and atlas frame. A turned
  // streak needs all launch velocity components, even those along a null axis.
  const turn = outputsOf(profile).some(([, o]) => o.shape.kind === 'stretched' && (o.rotation || o.hinge))
  return `
    p.axisX=vec4f(basis*launchRotate(direction,launchRotate(q,vec3f(1.,0.,0.))),${sx});
    p.axisY=vec4f(basis*launchRotate(direction,launchRotate(q,vec3f(0.,1.,0.))),${sy});
    p.axisZ=vec4f(basis*launchRotate(direction,launchRotate(q,vec3f(0.,0.,-1.))),${sz});
    let tileSeed=randomSeed(seed,5u);
    p.poseKeys=vec4f(vec4u(motionSeed&65535u,motionSeed>>16u,tileSeed&65535u,tileSeed>>16u));
    ${
      turn
        ? `p.style=vec4f(velocity.xy,p.style.zw);
    p.launch.w=-velocity.z;`
        : ''
    }`
}

// Fixed stream numbers match motionAngles in motion.ts. The camera-facing
// Z roll was already sampled by launchCode and remains in the short layout.
function motionAngle(range: readonly [number, number], channel: number) {
  const [a, b] = range
  return a === b ? literal(a) : `(${literal(a)}+(${literal(b)}-${literal(a)})*drawRandom(seed,${channel}u))`
}

export function orientation({ motion: m }: EmitterProfile) {
  const angle = (axis: number) =>
    `(${motionAngle(m.startRotation[axis], 5 + axis)}+age*${motionAngle(m.angularVelocity[axis], 8 + axis)})`
  return `
fn drawRandom(seed:u32,stream:u32)->f32 {
  var x=seed+0x9e3779b9u*stream;
  x=(x^(x>>16u))*0x7feb352du;
  x=(x^(x>>15u))*0x846ca68bu;
  return f32(x^(x>>16u))*(1./4294967296.);
}
fn drawRotation(q:vec4f)->mat3x3f {
  let x=q.x; let y=q.y; let z=q.z; let w=q.w;
  return mat3x3f(vec3f(1.-2.*(y*y+z*z),2.*(x*y+z*w),2.*(x*z-y*w)),
                 vec3f(2.*(x*y-z*w),1.-2.*(x*x+z*z),2.*(y*z+x*w)),
                 vec3f(2.*(x*z+y*w),2.*(y*z-x*w),1.-2.*(x*x+y*y)));
}
fn drawSpin(keys:vec4f,style:vec4f,age:f32)->mat3x3f {
  let seed=u32(keys.x)|(u32(keys.y)<<16u);
  let angles=vec3f(-${angle(0)},-${angle(1)},style.z+age*style.w)*.5;
  let s=sin(angles);
  let v=cos(angles);
  let q=vec4f(s.x*v.y*v.z+v.x*s.y*s.z,v.x*s.y*v.z-s.x*v.y*s.z,
              v.x*v.y*s.z-s.x*s.y*v.z,v.x*v.y*v.z+s.x*s.y*s.z);
  return drawRotation(normalize(q));
}
fn drawBasis(a:vec4f,b:vec4f,c:vec4f,keys:vec4f,style:vec4f,age:f32)->mat3x3f {
  return mat3x3f(a.xyz,b.xyz,c.xyz)*drawSpin(keys,style,age);
}`
}

/** Express the upright root's acceleration in the same emitter-local,
 * Z-reflected frame as the pre-projection launch velocity. */
export function localGravity(profile: EmitterProfile) {
  if (motionColumns(profile)) return 'vec3f(0.)'
  const { rotation, gravity } = profile.motion
  const q = rotation.map(n => literal(n / Math.hypot(...rotation)))
  return `(transpose(drawRotation(vec4f(${q.join(',')})))*${vector(gravity)}*vec3f(1.,1.,-1.))`
}

/** Hinge evaluation is needed before the sorted index exists. Emit the same
 * bounded (<=16 keys) piecewise polynomial for sorting and drawing. */
export function curveBody(keys: Curve) {
  const result = [`if(t<=${literal(keys[0][0])}){return ${literal(keys[0][1])};}`]
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1],
      b = keys[i],
      width = b[0] - a[0],
      d = b[1] - a[1]
    const m = (a[3] ?? 0) * width,
      n = (b[2] ?? 0) * width
    const slope =
      a.length === 2
        ? literal(d)
        : `(${literal(m)}+s*(${literal(3 * d - 2 * m - n)}+s*${literal(m + n - 2 * d)}))`
    result.push(`if(t<=${literal(b[0])}){
      let s=(t-${literal(a[0])})/${literal(width)};
      return ${literal(a[1])}+s*${slope};
    }`)
  }
  result.push(`return ${literal(keys.at(-1)![1])};`)
  return result.join('\n')
}

export function drawTransform(o: Output) {
  const [x, y, z] = (o.rotation ?? [0, 0, 0]).map(n => n * 0.5)
  const sx = Math.sin(x),
    sy = Math.sin(y),
    sz = Math.sin(z)
  const cx = Math.cos(x),
    cy = Math.cos(y),
    cz = Math.cos(z)
  // Output transforms follow Three XYZ, independently of the particle's YXZ.
  const q = [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ]
  const h = o.hinge
  const axis = h?.axis.map(n => n / Math.hypot(...h.axis))
  return `
${h ? `fn drawAngle(t:f32)->f32 {${curveBody(h.angle)}}` : ''}
fn drawLocal(phase:f32)->mat4x4f {
  let q=vec4f(${q.map(literal).join(',')});
  let pivot=${vector(o.pivot ?? [0, 0, 0])};
  let offset=${vector(o.offset ?? [0, 0, 0])};
  ${
    h
      ? `
  let angle=.5*drawAngle(phase);
  let axisAngle=normalize(vec4f(${vector(axis!)}*sin(angle),cos(angle)));
  let rot=vec4f(axisAngle.w*q.xyz+q.w*axisAngle.xyz+cross(axisAngle.xyz,q.xyz),axisAngle.w*q.w-dot(axisAngle.xyz,q.xyz));
  let roll=select(0.,2.*atan2(rot.z,rot.w),abs(rot.z)+abs(rot.w)>1e-20);
  let translation=pivot+drawRotation(axisAngle)*(offset-pivot);`
      : `
  let rot=q;
  let roll=${literal(o.rotation?.[2] ?? 0)};
  let translation=${o.pivot ? 'pivot+drawRotation(q)*(offset-pivot)' : 'offset'};`
  }
  let r=drawRotation(rot);
  return mat4x4f(vec4f(r[0],0.),vec4f(r[1],0.),vec4f(r[2],0.),vec4f(translation,roll));
}`
}

/** Use the exact same displaced anchor for visibility, sorting and raster. */
export function sortCenter(profile: EmitterProfile, o: Output) {
  if (!o.offset && !o.pivot) return
  return (stride: number) => `
${orientation(profile)}
${drawTransform(o)}
fn outputCenter(base:u32)->vec3f {
  let pos=rows[base];
  let shift=rows[base+5u];
  let t=${profile.motion.sweep ? `rows[base+${stride - 8}u].x` : 'clamp(pos.w/rows[base+1u].w,0.,1.)'};
  let at=base+${stride - 7}u;
  let basis=drawBasis(rows[at],rows[at+1u],rows[at+2u],rows[at+3u],rows[at+5u],pos.w);
  return pos.xyz+shift.xyz+basis*(drawLocal(t)[3].xyz*shift.w);
}`
}
