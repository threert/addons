import type * as T from 'three/webgpu'
import type { GpuParticleNodes, GpuParticlePool } from '../pool/types.ts'
import { check } from '../../error.ts'

export interface PoolMotion {
  readonly mesh: T.Mesh
  readonly nodes: GpuParticleNodes
  readonly pool: GpuParticlePool
  /** A retained strip uses a canonical row per sample, with two vertices. */
  readonly trail?: { readonly history: T.StorageBufferAttribute; readonly capacity: number }
  /** Canonical live row. In sorted views this is the result of the gather. */
  readonly index: T.Node<'uint'>
  /** Final world vertex, including the material program's vertex stage. */
  readonly position: T.Node<'vec3'>
}

type Entry = { base: number; time: number }
const maxOrdinals = 1 << 20

/** One safe integer per submitted row, including device-evaluated bursts.
 * Row, ordinal, sort key and seed by themselves
 * cannot identify repeated plays, sibling outputs or a freshly launched shot. */
export function ordinaryIdentities(capacity: number) {
  let previous = new Map<string, Entry>(),
    next = new Map<string, Entry>()
  let serial = 0
  const ids = new Float64Array(capacity)
  let ordered: Float64Array | undefined
  function shot(
    play: string,
    layer: string,
    burst: string,
    start: number,
    seed: number,
    output: number,
    time: number,
  ) {
    const owner = JSON.stringify([play, layer, burst, start, seed, output])
    const cached = previous.get(owner)
    const base = cached && time >= cached.time ? cached.base : ++serial * maxOrdinals
    check(Number.isSafeInteger(base + maxOrdinals - 1), '/frame/particleMotion', 'exhausted shot identities')
    next.set(owner, { base, time })
    return base
  }
  function commit() {
    const former = previous
    previous = next
    next = former
    next.clear()
  }
  function abort() {
    previous.clear()
    next.clear()
  }
  function permute(order: Uint32Array) {
    ordered ??= new Float64Array(capacity)
    for (let i = 0; i < order.length; i++) ordered[i] = ids[order[i]]
    ids.set(ordered.subarray(0, order.length))
  }
  return { ids, shot, commit, abort, permute }
}

export interface OrdinaryMotion extends ReturnType<typeof ordinaryIdentities> {
  /** Device sort reads the canonical row from a second, read-only binding.
   * CPU sort permutes ids together with the material and particle streams. */
  index?: T.Node<'uint'>
}
export type ParticleMotion = PoolMotion | OrdinaryMotion
const registered = new WeakMap<T.Object3D, ParticleMotion>()
function attach(mesh: T.Mesh, value: ParticleMotion) {
  registered.set(mesh, value)
  return () => {
    if (registered.get(mesh) === value) registered.delete(mesh)
  }
}
export function registerPoolMotion(value: PoolMotion) {
  return attach(value.mesh, value)
}
export function registerOrdinaryMotion(mesh: T.Mesh, value: OrdinaryMotion) {
  return attach(mesh, value)
}
export function particleMotionFor(mesh: T.Object3D) {
  return registered.get(mesh)
}
