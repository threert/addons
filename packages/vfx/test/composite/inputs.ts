import { PlaneGeometry, MeshBasicMaterial, Object3D, Scene, Texture, Vector3 } from 'three/webgpu'
import { createEffectPlayer, defineEffect, native, mesh } from '@threert/vfx/webgpu'

export async function checkInputTypes() {
  const effect = defineEffect({
    duration: 1,
    inputs: { target: new Object3D(), direction: new Vector3(), map: new Texture() },
    create({ inputs }) {
      const object = new Object3D()
      const texture: Texture = inputs.map
      return {
        object,
        update({ inputs }) {
          object.position.copy(inputs.target.position).add(inputs.direction)
          texture.offset.copy(inputs.map.offset)
          // @ts-expect-error Bindings can only be changed through the handle.
          inputs.target = object
        },
        dispose() {},
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene: new Scene() })
  const handle = player.play({ inputs: { direction: new Vector3(1, 2, 3) } })
  handle.setInput('map', new Texture())
  // @ts-expect-error Incorrect reference type.
  handle.setInput('direction', new Texture())
  // @ts-expect-error Undeclared key.
  handle.setInput('typo', new Texture())
  // @ts-expect-error Only declared inputs can be supplied.
  player.play({ inputs: { missing: new Object3D() } })
  await player.dispose()
}

export function checkLayerInputTypes() {
  const inputs = { target: new Object3D() }
  return defineEffect({
    duration: 1,
    inputs,
    layers: {
      tracker: native<typeof inputs>({
        create({ inputs }) {
          const object = new Object3D()
          object.position.copy(inputs.target.position)
          return { object, dispose() {} }
        },
      }),
      halo: mesh<typeof inputs>({
        geometry: new PlaneGeometry(),
        material: {
          createMeshMaterial: () => ({ material: new MeshBasicMaterial(), update() {}, dispose() {} }),
        },
        inputs: frame => ({ height: frame.inputs.target.position.y }),
      }),
    },
  })
}
