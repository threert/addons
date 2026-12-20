import * as T from 'three/webgpu'
import { texture, wgsl, wgslFn } from 'three/tsl'
import type { Output } from '../model.ts'

// One descriptor and at most 16 source keys per row. No time resampling.
export const width = 17
export const layout = ['opacity', 'x', 'y', 'z'] as const
function rows(o: Output) {
  const size = o.size
  const axes = (['x', 'y', 'z'] as const).map(axis => (Array.isArray(size) ? size : size?.[axis]))
  return [o.opacity, ...axes]
}
export const functions = wgsl(`
fn lifetimeValue(table:texture_2d<f32>, row:i32, t:f32)->f32 {
  let header=textureLoad(table,vec2i(0,row),0);
  if(header.x==0.){return header.z;}
  var a=textureLoad(table,vec2i(1,row),0);
  if(t<=a.x){return a.y;}
  let count=i32(header.x);
  for(var i=2;i<=count;i++){
    let b=textureLoad(table,vec2i(i,row),0);
    if(t<=b.x){
      let width=b.x-a.x;
      let s=(t-a.x)/width;
      let delta=b.y-a.y;
      if(header.y==0.){return a.y+s*delta;}
      let m=a.w*width;
      let n=b.z*width;
      return a.y+s*(m+s*((3.*delta-2.*m-n)+s*(m+n-2.*delta)));
    }
    a=b;
  }
  return a.y;
}`)
const sample = wgslFn<T.Node[]>(
  `
fn fourChannels(data:texture_2d<f32>,offset:f32,age:f32)->vec4f{
  let r=i32(offset);
  let t=clamp(age,0.,1.);
  return vec4f(lifetimeValue(data,r,t),lifetimeValue(data,r+1,t),lifetimeValue(data,r+2,t),lifetimeValue(data,r+3,t));
}`,
  [functions],
)
/** Four rows per output. A single texture serves all shapes and plays. */
export function curveTable(outputs: readonly Output[]) {
  const height = Math.max(1, outputs.length * layout.length)
  if (height > 8192) throw RangeError('Too many particle curves for one WebGPU texture')
  const data = new Float32Array(height * width * 4)
  for (const [index, o] of outputs.entries()) {
    for (const [channel, curve] of rows(o).entries()) {
      const offset = (index * layout.length + channel) * width * 4
      if (curve && curve.length >= width) throw RangeError('Particle curve exceeds 16 keys')
      data.set([curve?.length ?? 0, curve?.[0].length === 4 ? 1 : 0, 1, 0], offset)
      curve?.forEach((k, n) => data.set(k, offset + (n + 1) * 4))
    }
  }
  const image = new T.DataTexture(data, width, height, T.RGBAFormat, T.FloatType)
  image.name = 'VFX | lifetime keys'
  image.magFilter = image.minFilter = T.NearestFilter
  image.generateMipmaps = false
  image.needsUpdate = true
  const node = texture(image)
  const read = (row: T.Node, age: T.Node) => sample(node, row, age) as T.Node<'vec4'>
  return { image, data, read, dispose: () => image.dispose() }
}
export type CurveTable = ReturnType<typeof curveTable>
