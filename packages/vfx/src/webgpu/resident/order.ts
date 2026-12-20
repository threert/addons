import * as T from 'three/webgpu'
import { instanceIndex, texture, uint, uniform, wgslFn } from 'three/tsl'
import { orderHeight, orderWidth, varyingTransform } from '../../execution/resident.ts'
import { outputsOf } from '../../renderers/index.ts'
import type { EmitterProfile, Output } from '../../model.ts'
import { curveTable, layout } from '../curves.ts'
import { blocks, levels, type Lifetime, type Selection } from './lifetime.ts'

const select = wgslFn<T.Node[]>(`
fn residentSurvivor(index:texture_2d<u32>,id:u32,count:u32,bits:u32,stride:u32,selection:vec4f,first:f32)->vec3f{
  let live=u32(selection.x);
  let total=u32(selection.y);
  let grant=u32(selection.z);
  let base=u32(selection.w);
  let w=textureDimensions(index).x;
  var ordinal=id;
  if(live<count){
    // Query the kth smallest original ordinal in the surviving prefix.
    var lo=0u;
    var hi=live;
    var k=id;
    ordinal=0u;
    for(var i=0u;i<bits;i++){
      let a=i*stride+(lo>>5u);
      let b=i*stride+(hi>>5u);
      let x=textureLoad(index,vec2u(a%w,a/w),0);
      let y=textureLoad(index,vec2u(b%w,b/w),0);
      let l=x.z+countOneBits(x.y&((1u<<(lo&31u))-1u));
      let h=y.z+countOneBits(y.y&((1u<<(hi&31u))-1u));
      let left=hi-lo-(h-l);
      ordinal*=2u;
      if(k<left){lo-=l;hi-=h;}
      else{
        k-=left;
        lo=x.w+l;
        hi=y.w+h;
        ordinal+=1u;
      }
    }
  }
  var slot=f32(id);
  if(grant!=total){
    // Invert the quality allocator's stratified sample. Each factor can
    // reach 2^20. Long division in base 1024 keeps every intermediate in u32.
    let k=base+id;
    let x=2u*k+1u;
    let den=2u*total;
    let upper=(x>>10u)*grant;
    let remainder=(upper%den)*1024u+(x&1023u)*grant;
    let rank=(upper/den)*1024u+remainder/den;
    // The signed difference is bounded by 2*total. Unsigned subtraction
    // maps negative differences above the acceptance interval.
    let delta=(2u*rank+1u)*total-2u*k*grant;
    slot=select(-1.,f32(rank)-first,delta<2u*grant);
  }
  let row=textureLoad(index,vec2u(ordinal%w,ordinal/w),0);
  return vec3f(f32(ordinal),max(.0001,bitcast<f32>(row.x)),slot);
}`)

/** One immutable texture per launch. Hidden outputs can return without
 * rebuilding the identity mapping, checkpoint buffers or animation keys. */
export function createOrder(profile: EmitterProfile, count: number) {
  const table = new T.DataTexture(
    new Uint32Array(orderWidth * orderHeight(count) * 4),
    orderWidth,
    orderHeight(count),
    T.RGBAIntegerFormat,
    T.UnsignedIntType,
  )
  table.magFilter = table.minFilter = T.NearestFilter
  table.name = 'VFX | particle lifetime index'
  table.generateMipmaps = false
  table.needsUpdate = true
  const source = texture(table).setSampler(false)
  const selection = uniform(new T.Vector4(count, count, count, 0)),
    first = uniform(0)
  const outputs = outputsOf(profile).map(([, o]) => o)
  // Use the same Hermite evaluator and key format as the material attributes.
  const transforms = outputs.some(varyingTransform)
    ? curveTable(
        outputs.map(o => ({
          ...o,
          opacity: o.hinge?.angle,
          size: Array.isArray(o.gain) ? o.gain : undefined,
        })),
      )
    : undefined
  if (transforms) transforms.image.name = 'VFX | per-particle transform curves'
  function initialize(index: Lifetime) {
    table.image.data = index.rows
    table.needsUpdate = true
  }
  function update(value?: Selection) {
    if (!value) return
    selection.value.set(value.alive, value.total, value.grant, value.base)
    first.value = value.first
  }
  function sample() {
    return (
      select(
        source,
        instanceIndex,
        uint(count),
        uint(levels(count)),
        uint(blocks(count)),
        selection,
        first,
      ) as T.Node<'vec3'>
    ).toVar()
  }
  function local(o: Output, phase: T.Node<'float'>) {
    if (!transforms || !varyingTransform(o)) return
    const row = outputs.indexOf(o)
    if (row < 0) throw Error('Unexpected output for lifetime index')
    return transforms.read(uint(row * layout.length), phase).toVar()
  }
  return {
    initialize,
    update,
    sample,
    local,
    dispose() {
      table.dispose()
      transforms?.dispose()
    },
  }
}
export type DeviceOrder = ReturnType<typeof createOrder>
