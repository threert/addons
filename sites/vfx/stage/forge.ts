import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  normalWorld,
  positionWorld,
  positionLocal,
  texture,
  uniform,
  uv,
  vec2,
  wgslFn,
} from 'three/tsl'
import type { Uniforms } from './materials.ts'
import type { Sample } from './contract.ts'

const edgeLight = wgslFn<T.Node[]>(`
fn forgeBlade(paint:vec4f,n:vec3f,view:vec3f,u:f32,noise:f32,clock:f32,recipe:vec3f)->vec3f {
 let front=1.02-1.12*recipe.x;
 let dv=front-mix(noise,saturate(u*.8+noise*.2),.7);
 if(dv<0.){discard;}
 let v=normalize(view);
 let light=vec3f(.089136,.235573,-.96776);
 let sunlight=vec3f(1.88,2.38,2.8);
 let spec=pow(saturate(dot(n,normalize(light+v))),431.96)*17.5984*saturate(dot(n,light));
 let envRay=reflect(-v,n);
 let env=mix(vec3f(.014,.018,.024),vec3f(.14,.17,.23),saturate(envRay.y*.6+.4));
 let nv=saturate(dot(n,v));
 let fres=pow(1.-nv,4.);
 let albedo=mix(vec3f(.00232,.00248,.00350),vec3f(.02198,.02452,.03631),paint.a);
 let hamon=(1.-smoothstep(0.,.02,abs(paint.r-.42-.05*sin(u*70.))))*paint.a;
 let base=albedo*(vec3f(.35)+.9*saturate(dot(n,light))*sunlight);
 let shine=(env*.8*mix(.2+.5*paint.a,1.,fres)+spec*sunlight)*vec3f(.52252,.57048,.82757);
 let rim=vec3f(.10,.08,.34)*pow(1.-nv,3.5);
 let pulse=.75+.25*sin(u*14.-clock*7.53984);
 let edge=pow(saturate(paint.r),2.);
 let glow=vec3f(.55,.5,1.6)*1.6*(edge+hamon*.35)*(.75+.25*pulse);
let lines=vec3f(.45,.35,1.5)*2.*(paint.g+paint.b)*pulse;
 let run=.6+.4*sin(u*22.-clock*9.);
 let charge=vec3f(1.5,.75,2.4)*recipe.z*paint.a*(.35+1.4*edge+.5*fres)*run;
 let band=(1.-smoothstep(0.,.08,dv))*step(.001,recipe.x);
 return base+shine+rim+(glow+lines+charge)*recipe.y+vec3f(2.2,1.4,4.)*band*band;
}`)
export async function forge(pivot: T.Group, state: Uniforms) {
  const map = await new T.TextureLoader().loadAsync('world/temper.png')
  map.wrapS = map.wrapT = T.RepeatWrapping
  const setup = uniform(new T.Vector3())
  const mat = new T.MeshBasicNodeMaterial()
  mat.name = 'Tempered steel'
  mat.side = T.DoubleSide
  const q = positionLocal.zy.mul(vec2(-6, 6)).add(positionLocal.x.mul(9.1))
  mat.colorNode = edgeLight(
    attribute('paint', 'vec4'),
    normalWorld,
    cameraPosition.sub(positionWorld),
    uv().x,
    texture(map, q).r,
    state.time,
    setup,
  ) as T.Node<'vec3'>
  const meshes = [pivot.children[22], pivot.children[23]] as T.Mesh<
    T.BufferGeometry,
    T.MeshBasicNodeMaterial
  >[]
  meshes[0].material.dispose()
  for (const mesh of meshes) {
    mesh.material = mat
    mesh.matrixAutoUpdate = false
    mesh.frustumCulled = false
  }
  const names = ['katana', 'saya']
  const z = new T.Vector3()
  function draw({ marks }: Sample) {
    const { blade } = marks
    if (blade) {
      setup.value.copy(blade)
      setup.value.y += 3 * Math.sin(Math.PI * blade.x)
    }
    for (const [i, m] of meshes.entries()) {
      const key = names[i],
        pos = marks[key]
      m.visible = !!pos && !!blade && blade.x < 0.999
      if (!m.visible) continue
      z.copy(marks[key + 'F']).negate()
      m.matrix
        .makeBasis(marks[key + 'R'], marks[key + 'U'], z)
        .scale(marks[key + 'S'])
        .setPosition(pos)
      m.matrixWorldNeedsUpdate = true
    }
  }
  return { draw, dispose: () => map.dispose() }
}
