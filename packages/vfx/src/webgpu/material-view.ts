import type * as T from 'three/webgpu'
import { cameraProjectionMatrix, cameraWorldMatrix, wgslFn } from 'three/tsl'
import type { MaterialProgramSpec } from '../material-types.ts'
import { applyRenderState } from './render-state.ts'
const ownedPrograms = new WeakMap<T.Material, Pick<MaterialProgramSpec, 'id' | 'domain'>>()
/** Associate a compiled draw with its declaration, independent of
 * user-editable material names. The mapping expires on disposal. */
export function linkedMaterialId(material: T.Material) {
  return ownedPrograms.get(material)?.id
}
export function linkedMaterialDomain(material: T.Material) {
  return ownedPrograms.get(material)?.domain
}
const toEye = wgslFn<T.Node[]>(`
fn particleView(world:vec3f,camera:mat4x4f,projection:mat4x4f)->vec3f{
  let line=camera[3].xyz-world;
  if(projection[3].w!=0.||dot(line,line)<1e-24){return normalize(camera[2].xyz);}
  return normalize(line);
}`)
export const viewOf = (p: T.Node<'vec3'>) =>
  toEye(p, cameraWorldMatrix, cameraProjectionMatrix) as T.Node<'vec3'>

/** A factory may share compiled graphs. A mutable node material belongs to
 * a single draw for its whole lifetime, including failed setup and prewarm. */
export function claimMaterial(instance: T.NodeMaterial, spec: MaterialProgramSpec) {
  const material = spec.id
  if (!instance?.isNodeMaterial) throw TypeError('Expected a NodeMaterial for ' + material)
  if (ownedPrograms.has(instance))
    throw TypeError('Material factory reused an active instance for ' + material)
  applyRenderState(instance, spec.render)
  ownedPrograms.set(instance, { id: material, domain: spec.domain })
  function release() {
    ownedPrograms.delete(instance)
    instance.removeEventListener('dispose', release)
  }
  instance.addEventListener('dispose', release)
  return instance
}
