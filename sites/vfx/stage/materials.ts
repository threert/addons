import * as T from 'three/webgpu'
import { uniform, wgslFn } from 'three/tsl'
export function fogState() {
  return {
    bases: uniform(new T.Matrix4()),
    tile: uniform(new T.Vector4()),
    places: uniform(new T.Matrix4()),
    lights: uniform(new T.Matrix4()),
  }
}
export function timeUniforms() {
  return {
    fog: fogState(),
    time: uniform(0),
    charge: uniform(0),
    window: uniform(new T.Vector4()),
    slice: uniform(0),
    lamps: uniform(new T.Matrix4()),
    colors: uniform(new T.Matrix4()),
    target: uniform(new T.Vector3()),
    reflectivity: uniform(1),
    lightColor: uniform(new T.Vector3(1, 1, 1)),
  }
}
export type Uniforms = ReturnType<typeof timeUniforms>

export const metal = wgslFn<T.Node[]>(`
fn armor(base:vec3f, lit:vec3f, rune:vec3f, n:vec3f, view:vec3f, clock:f32, charge:f32) -> vec3f {
  let v = normalize(view);
  let l = vec3f(.089136,.235573,-.96776);
  let sun = vec3f(1.88,2.38,2.80);
  let edge = 1.-saturate(dot(v,n));
  let shine = pow(saturate(dot(normalize(v+l),n)),128.);
  let sky = vec3f(.25,.31,.37) * (.75+.45*n.y);
  let diffuse = base * (sky + sun*saturate(dot(l,n)))*1.10 + vec3f(.010,.014,.016)*(.65+.38*n.y);
  let rim = sky*pow(edge,4.) * (.53+charge*.18);
  let glow = vec3f(4.8,2.5,.768)*lit.r + rune.r*vec3f(1.6,.832,.256)*(.09+.03*sin(clock*3.14));
  return diffuse*1.20 + rim*1.38 + glow + sun*shine*.89;
}`)
