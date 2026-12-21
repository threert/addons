import * as T from 'three/webgpu'
import { cameraPosition, normalWorld, positionWorld, texture, vec3, wgslFn } from 'three/tsl'
import type { Host } from '../../stage/cast.ts'

// Convert the source HDR output into the live stage's linear colour response before bloom.
export const radiance = wgslFn<T.Node[]>(`fn exRadiance(value:vec4f)->vec4f {
    let red=max(value.r,0.);
    let weight=1.-smoothstep(.53,.94,value.g/max(red,.001));
    let accent=weight*red;
    let reflected=min(1.65,accent)*smoothstep(.018,.21,red);
    let curve=.262-.149*smoothstep(.13,.75,red)+.143*smoothstep(1.65,3.,red);
    return value+vec4f(-accent*curve,reflected*.047,reflected*.033,0.);
}`)

const spill = wgslFn<
  T.Node[]
>(`fn exBounce(plate:vec3f,base:vec3f,p:vec3f,n:vec3f,view:vec3f,lamps:mat4x4f,tints:mat4x4f)->vec3f {
    var c=plate;
    let eye=normalize(view);
    let grazing=pow(1.-saturate(dot(n,eye)),4.);
    for(var j=0;j<4;j++){
        let dp=lamps[j].xyz-p;
        let d2=max(dot(dp,dp),.038);
        let l=dp*inverseSqrt(d2);
        let mask=saturate(1.-d2*lamps[j].w);
        let power=mask*mask/max(.17,d2);
        let nl=saturate(dot(l,n));
        let ndh=saturate(dot(n,normalize(eye+l)));
        let shine=pow(ndh,72.)*.21+pow(ndh,9.)*.026;
        let face=(base*.52+.014)*nl+shine*(.37+.63*nl);
        let back=.009*(.5+.5*dot(l,n))+.024*grazing;
        c+=tints[j].rgb*vec3f(.94,.68,.55)*(face+back)*power;
    }
    return c;
}`)

export function illuminate(h: Host) {
  const hero = h.scene.getObjectByName('Nyx')
  if (!(hero instanceof T.SkinnedMesh) || !(hero.material instanceof T.MeshBasicNodeMaterial)) return () => {}
  const original = hero.material
  if (!original.colorNode) return () => {}
  const lit = original.clone()
  const base = original.map ? texture(original.map).rgb : vec3(0.055)
  lit.colorNode = spill(
    original.colorNode,
    base,
    positionWorld,
    normalWorld,
    cameraPosition.sub(positionWorld),
    h.state.lamps,
    h.state.colors,
  ) as T.Node<'vec3'>
  hero.material = lit
  return () => {
    if (hero.material === lit) hero.material = original
    lit.dispose()
  }
}
