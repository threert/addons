import * as T from 'three/webgpu'
import { attribute, cameraPosition, uv } from 'three/tsl'
import { discharge } from '@threert/materials/nodes'
export { glyph, scar } from '@threert/materials/nodes'

export function layer(name: string, node: T.Node, additive: boolean, tint: number) {
  const m = new T.MeshBasicNodeMaterial()
  m.name = name
  m.transparent = true
  m.depthWrite = false
  m.forceSinglePass = true
  m.side = T.DoubleSide
  m.blending = additive ? T.AdditiveBlending : T.NormalBlending
  m.colorNode = node as T.Node<'vec4'>
  m.color.setHex(tint)
  return m
}

export function boltMaterial(clock: T.Node<'float'>, gain: T.Node<'float'>, lightColor: T.Node<'vec3'>) {
  const energy = attribute('energy', 'vec3')
  const cameraTint = lightColor.mul(
    cameraPosition.y.lessThan(0).select(energy.y.lessThan(1.5).select(0.1, 0), 1),
  )
  const direct = discharge(uv(), energy, clock, gain, cameraTint) as T.Node<'vec3'>
  const material = layer('ThunderBolts', direct, true, 0x729aff)
  material.color.multiplyScalar(2.5)
  return material
}
