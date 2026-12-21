import * as T from 'three/webgpu'
import {
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  positionGeometry,
  screenUV,
  vec2,
  vec4,
} from 'three/tsl'
import { type Cast, code } from '../../shared/cosmic/common.ts'

// The arena already contains the cold sky term. Only accumulate the local
// illumination of the low atmospheric layer, clipped to the actual depth
// along the eye ray. The mirror is below the layer and receives no second pass.
const scatter = code(`
fn bolideHaze(eye:vec3f,view:vec3f,wall:f32,pos:mat4x4f,col:mat4x4f)->vec4f{
  if(eye.y<0.){discard;}
  let ray=normalize(view);
  let stop=wall*length(view);
  let dy=min(-.0001,ray.y);
  let a=max(0.,(1.4-eye.y)/dy);
  let b=min(-eye.y/dy,stop);
  var sum=vec3f(0.);
  for(var j=0;j<4;j++){
    if(pos[j].w<=0.){continue;}
    let lamp=pos[j].xyz;
    let offset=lamp-eye;
    let along=dot(offset,ray);
    if(along<0.){continue;}
    let R=max(1.,inverseSqrt(pos[j].w));
    let power=col[j].b;
    let radius=max(.58,(R-3.)/6.);
    let heat=saturate(power/radius*.065);
    let impact=step(1.,col[j].w);
    let age=max(0.,col[j].w-1.);
    let energy=col[j].rgb*vec3f(1.63,1.14,1.);
    let release=1.-impact*.39*(1.-smoothstep(.02,.24,age));
    if(b>a && ray.y<0.){
      let x=clamp(along,a,b);
      let delta=offset-ray*x;
      let rr=dot(delta,delta);
      let fog=pow(saturate(1.-rr*pos[j].w),2.);
      let cover=(1.-exp(-.33*(b-a)))*smoothstep(.12,.75,eye.y+ray.y*x);
      let gain=mix(.048,.34+.43*smoothstep(.15,.38,age),impact)*release;
      sum+=energy*(falloff(rr,R)*fog*cover*gain);
    }
    let reach=radius*mix(1.02+.48*heat,1.69+.96*heat,impact);
    let gate=smoothstep(along-reach*.51,along-.15*radius,stop);
    let miss=length(offset-ray*along)/reach;
    let halo=exp2(-4.8*miss*miss)+.034*exp2(-.83*miss*miss);
    sum+=energy*(halo*gate*mix(.0036,.0082,impact)*heat*release);
    // Specular feet of the shock spread over wet stone. Restrict them to
    // plane intersections so they never paint the foreground character.
    let floorY=eye.y+stop*ray.y;
    if(abs(floorY)<.12){
      let mirrored=lamp*vec3f(1.,-1.,1.)-eye;
      let spread=radius*(.93+impact*(.47+age*3.1));
      let d=length(mirrored-ray*dot(mirrored,ray))/spread;
      let glint=exp2(-3.87*d*d)+.09*exp2(-.88*d*d);
      let gain=mix(.0032,.018+.041*exp(-5.1*age),impact)*release;
      sum+=energy*(glint*gain*(1.-smoothstep(.05,.12,abs(floorY))));
    }
  }
  return vec4f(sum,0.);
}
fn falloff(x:f32,r:f32)->f32{return 1./(1.+x+.007*r*r);}
`)

export function gauze(cast: Cast) {
  const { lamps, colors } = cast.host.state
  const ndc = screenUV.mul(vec2(2, -2)).add(vec2(-1, 1))
  const view = cameraProjectionMatrixInverse.mul(vec4(ndc, 1, 1)).xyz
  const ray = cameraWorldMatrix.mul(vec4(view.div(view.z.negate()), 0)).xyz
  const mat = cast.material(
    'Starfall | ground fog illumination',
    scatter(cameraPosition, ray, cast.eye, lamps, colors),
    'add',
  )
  mat.vertexNode = vec4(positionGeometry.xy, 0, 1)
  mat.depthTest = false
  const quad = cast.mesh(new T.PlaneGeometry(2, 2), mat, 48)
  quad.userData.threeRTComposite = true
  quad.layers.set(29)
  return () => {
    quad.visible = lamps.value.elements[3] > 0
  }
}
