import * as T from 'three/webgpu'
import { instanceIndex, uint, uniform, uniformArray, vec4, wgslFn } from 'three/tsl'

// Match particles.ts: floor((rank + .5) * count / grant). Each factor
// is bounded by 2^20. Two base-1024 digits keep all intermediates in u32
// and preserve the exact ordinal on either side of a launch boundary.
const ordinal = wgslFn<T.Node[]>(`
fn statelessOrdinal(id:u32,selection:vec4f)->u32 {
  let total=u32(selection.x);
  let grant=u32(selection.y);
  if(total==grant){return id;}
  let first=u32(selection.z);
  let base=u32(selection.w);
  let x=2u*(first+id)+1u;
  let den=2u*grant;
  let upper=(x>>10u)*total;
  let remainder=(upper%den)*1024u+(x&1023u)*total;
  return (upper/den)*1024u+remainder/den-base;
}`)

/** One budget per layer. Each draw covers the consecutive ranks whose
 * stratified sample falls inside this group of equal-width launches. */
export function createSelection() {
  const control = uniform(new T.Vector4(1, 1, 0, 0))
  return {
    node: (ordinal(instanceIndex, control) as T.Node<'uint'>).toVar(),
    update(total: number, grant: number, first: number, base: number) {
      control.value.set(total, grant, first, base)
    },
  }
}

/** A monotone array of slot starts compacts all grants into a single draw.
 * Equal starts are legal: the last one owns the next visible particle. The
 * original local clock stays u32; the selection math only sees one slot. */
export function sharedSelection(slots: number, capacity: number, mixed: boolean) {
  const ranges = Array.from({ length: slots }, () => new T.Vector4(0, 0, 0, 0))
  const cuts = mixed ? Array.from({ length: slots }, () => new T.Vector4(0, 0, 0, 0)) : undefined
  const table = uniformArray(cuts ? [...ranges, ...cuts] : ranges, 'uvec4' as const)
  let slot: T.Node<'uint'> = uint(0)
  for (let stride = 2 ** (Math.ceil(Math.log2(slots)) - 1); stride >= 1; stride /= 2) {
    const trial = slot.add(uint(stride)).toVar(),
      last = uint(slots - 1)
    const next = trial.greaterThan(last).select(last, trial).toVar()
    const start = table.element(next).x
    slot = instanceIndex.greaterThanEqual(start).select(next, slot).toVar()
  }
  const range = table.element(slot).toVar()
  const local = instanceIndex.sub(range.x)
  // Prefixes of one width are compact, but the budget samples the entire
  // emitter. Keep both intervals when a play has more than one width.
  const selection = cuts ? vec4(table.element(slot.add(uint(slots)))) : vec4(range.z, range.y, 0, 0)
  const particle = ordinal(local, selection) as T.Node<'uint'>
  const node = slot.mul(uint(capacity)).add(particle).toVar()
  return {
    node,
    clock: range.w,
    ranges,
    cuts,
    compact() {
      let count = 0
      for (const slot of ranges) {
        slot.x = count
        count += slot.y
      }
      return count
    },
  }
}
