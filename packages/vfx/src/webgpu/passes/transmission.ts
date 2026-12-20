import type * as T from 'three/webgpu'
import { cameraProjectionMatrix, float, positionView, screenUV, texture, vec4, wgslFn } from 'three/tsl'
import { check } from '../../error.ts'

type UV = T.Node<'vec2'>
type SceneColor = (q: UV) => T.Node<'vec4'>
type SceneDepth = (q: UV) => T.Node<'float'>
type Surface = { sceneColor: SceneColor; sampleSceneDepth: SceneDepth }

/** Transmission remains active when a live shader input currently reads
 * zero. The object must stay out of both its backdrop and weighted gather. */
export function hasTransmission(material: T.Material) {
  const p = material as T.MeshPhysicalNodeMaterial
  return p.transmission > 0 || p.transmissionNode?.isNode === true
}

// Preserve the public SceneInputs contract. Only the paired callbacks from
// this pipeline opt into physical transmission, including through {...inputs}.
const pairs = new WeakMap<SceneColor, { sample: SceneDepth; attachment: T.DepthTexture }>()
export function registerTransmission(inputs: Surface, attachment: T.DepthTexture) {
  pairs.set(inputs.sceneColor, { sample: inputs.sampleSceneDepth, attachment })
}

// Reuse one compact shader function for all three dispersion channels.
// The camera projection produces standard WebGPU device depth. The scene
// pipeline rejects reversed or logarithmic depth when it creates the stack.
const transmitted = wgslFn<T.Node[]>(`
fn vfxTransmittedColor(image:texture_2d<f32>,linearSampler:sampler,opaque:texture_depth_2d,
  origin:vec2f,clip:vec4f,uv:vec2f,lod:f32)->vec4f{
  let size=vec2f(textureDimensions(image,0));
  let limit=vec2i(size)-vec2i(1);
  let front=clip.z/clip.w;
  let radius=(exp2(clamp(lod,0.,4.))-1.)*.375;
  let count=select(4,1,radius<1.e-5);
  var color=vec4f(0.);
  for(var i=0;i<count;i++){
    let d=vec2f(vec2i(i&1,i>>1))*2.-1.;
    let tap=uv+d*radius/size;
    let pixel=tap*size-.5;
    let cell=vec2i(floor(pixel));
    let f=fract(pixel);
    var clear=all(tap>=vec2f(0.))&&all(tap<vec2f(1.));
    // Use the same bilinear footprint as the color sampler. Blurring
    // prefiltered mip colors here would reintroduce foreground silhouettes.
    for(var j=0;j<4;j++){
      let p=vec2i(j&1,j>>1);
      let w=select(1.-f,f,p==vec2i(1));
      let depth=textureLoad(opaque,clamp(cell+p,vec2i(0),limit),0);
      clear=clear&&(w.x*w.y<1.e-6||depth>=front);
    }
    color+=textureSampleLevel(image,linearSampler,select(origin,tap,clear),0.);
  }
  return color/f32(count);
}`)

export function transmissionSampler(sceneColor?: SceneColor, sampleSceneDepth?: SceneDepth) {
  if (!sceneColor) return
  const depth = pairs.get(sceneColor)
  if (!depth) return
  check(
    !sampleSceneDepth || depth.sample === sampleSceneDepth,
    '/scenePipeline/inputs',
    'use the matching opaque depth sampler',
  )
  const color = sceneColor(screenUV),
    raw = texture(depth.attachment, screenUV)
  const clip = cameraProjectionMatrix.mul(vec4(positionView, 1))
  return (q: UV, lod?: T.Node<'float'>) =>
    transmitted(color, color, raw, screenUV, clip, q, lod ?? float(0)) as T.Node<'vec4'>
}
